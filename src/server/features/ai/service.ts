import { createHash } from "node:crypto";
import type Sqlite from "better-sqlite3";
import type {
    AiArticleSourceKind,
    AiProvider,
    AiRequestCredential,
    ArticleAiSummary,
    ArticleAiTranslation,
} from "../../../shared/ai.js";
import {
    DEFAULT_ARTICLE_SUMMARY_PROMPT,
    DEFAULT_ARTICLE_TRANSLATION_PROMPT,
} from "../../../shared/ai-prompts.js";
import type { AppSettings } from "../../../shared/types.js";
import { shareRequest } from "../../network/share-request.js";
import type { QuotaService } from "../../quota.js";
import { writeTransaction } from "../../sqlite.js";
import type { SettingsRepository } from "../settings/repository.js";
import {
    ARTICLE_GROUNDED_MAX_OUTPUT_TOKENS,
    ARTICLE_SUMMARY_MAX_OUTPUT_TOKENS,
    ARTICLE_SUMMARY_PROMPT_VERSION,
    articleSummaryNeedsWebSearch,
    articleSummarySystemPrompt,
    prepareArticleSummary,
    prepareYouTubeVideoSummary,
} from "./article-summary.js";
import {
    ARTICLE_TRANSLATION_MAX_OUTPUT_TOKENS,
    ARTICLE_TRANSLATION_PROMPT_VERSION,
    prepareArticleTranslation,
    renderArticleTranslation,
} from "./article-translation.js";
import type { CredentialCipherLike } from "./credential-cipher.js";
import { AiError } from "./errors.js";
import { AiModels } from "./models.js";
import type {
    StoredArticleAiSummary,
    StoredArticleAiTranslation,
} from "./records.js";
import type { AiRepository } from "./repository.js";
import type { AiProviderAdapter } from "./types.js";

function summaryPrompt(settings: AppSettings, id: string | null) {
    return id === null
        ? settings.summaryPrompt
        : settings.customPrompts.find((item) => item.id === id)?.prompt;
}

function requireCurrentPrompt(original: string, current: string | undefined) {
    if (original !== current) {
        throw new AiError(
            "PROMPT_CHANGED",
            409,
            "The prompt changed. Choose an AI action again.",
        );
    }
}

function articleChanged(action: "summarized" | "translated") {
    return new AiError(
        "ARTICLE_CHANGED",
        409,
        `The article changed while it was being ${action}. Try again.`,
    );
}

function promptVersion(
    prompt: string,
    defaultPrompt: string,
    defaultVersion: number,
): number {
    if (prompt === defaultPrompt) {
        return defaultVersion;
    }
    return customPromptVersion(defaultVersion, prompt);
}

function customPromptVersion(version: string | number, prompt: string): number {
    const digest = createHash("sha256")
        .update(`${version}\0${prompt}`)
        .digest();
    return -digest.readUIntBE(0, 6) - 1;
}

interface AiServiceOptions {
    credentialCipher: CredentialCipherLike | null;
    currentDate?: () => Date;
    providers?: ReadonlyMap<AiProvider, AiProviderAdapter>;
}

function publicSummary(summary: StoredArticleAiSummary): ArticleAiSummary {
    return {
        text: summary.text,
        promptId: summary.promptId,
        provider: summary.provider,
        model: summary.model,
        sourceKind: summary.sourceKind,
        generatedAt: summary.generatedAt,
        usage: summary.usage,
        grounding: summary.grounding,
    };
}

function publicTranslation(
    translation: StoredArticleAiTranslation,
): ArticleAiTranslation {
    return {
        html: translation.html,
        language: translation.language,
        provider: translation.provider,
        model: translation.model,
        sourceKind: translation.sourceKind,
        generatedAt: translation.generatedAt,
        usage: translation.usage,
    };
}

export class AiService {
    readonly models: AiModels;
    private readonly currentDate: () => Date;
    private readonly summariesInFlight = new Map<
        string,
        Promise<ArticleAiSummary | null>
    >();
    private readonly translationsInFlight = new Map<
        string,
        Promise<ArticleAiTranslation | null>
    >();

    constructor(
        private readonly database: {
            connection: Sqlite.Database;
            ai: AiRepository;
            settings: SettingsRepository;
            quotas: QuotaService;
        },
        options: AiServiceOptions,
    ) {
        this.models = new AiModels(
            database.ai,
            database.quotas,
            options.credentialCipher,
            options.providers,
        );
        this.currentDate = options.currentDate ?? (() => new Date());
    }

    async summarizeArticle(
        userId: number,
        articleId: number,
        promptId: string | null,
        regenerate = false,
        credential?: AiRequestCredential,
    ): Promise<ArticleAiSummary | null> {
        const prompt = summaryPrompt(
            this.database.settings.getSettings(userId),
            promptId,
        );
        if (prompt === undefined) {
            throw new AiError(
                "CUSTOM_PROMPT_NOT_FOUND",
                404,
                "This custom prompt no longer exists. Choose another AI action.",
            );
        }
        const article = this.database.ai.getArticleForAi(userId, articleId);
        if (!article) {
            return null;
        }
        const videoUrl =
            article.media?.provider === "youtube" ? article.url : null;
        const version = videoUrl
            ? customPromptVersion("youtube-video-summary-v1", prompt)
            : promptVersion(
                  prompt,
                  DEFAULT_ARTICLE_SUMMARY_PROMPT,
                  ARTICLE_SUMMARY_PROMPT_VERSION,
              );
        const useWebSearch = articleSummaryNeedsWebSearch(prompt);
        const key = `${userId}:${articleId}:${article.revision}:${promptId ?? "default"}:${version}`;
        const current = article.currentSummary;
        if (
            !regenerate &&
            !useWebSearch &&
            current?.promptVersion === version &&
            current.promptId === promptId
        ) {
            return publicSummary(current);
        }
        return shareRequest(this.summariesInFlight, key, async () => {
            const prepared = videoUrl
                ? prepareYouTubeVideoSummary(article)
                : prepareArticleSummary(article);
            const request = {
                system: articleSummarySystemPrompt(
                    prompt,
                    this.currentDate(),
                    useWebSearch,
                    videoUrl ? "youtube_video" : "article",
                ),
                input: prepared.input,
                ...(videoUrl ? { videoUrl } : {}),
                maxOutputTokens: useWebSearch
                    ? ARTICLE_GROUNDED_MAX_OUTPUT_TOKENS
                    : ARTICLE_SUMMARY_MAX_OUTPUT_TOKENS,
                webSearch: useWebSearch,
            };
            const generated = await this.models.generate(
                userId,
                request,
                credential,
            );
            const summary = {
                ...generated,
                promptId,
                sourceKind: prepared.sourceKind,
            };
            const finish = () => {
                const settings = this.database.settings.findSettings(userId);
                if (!settings) {
                    return null;
                }
                requireCurrentPrompt(prompt, summaryPrompt(settings, promptId));
                if (useWebSearch) {
                    if (
                        !this.database.ai.isCurrentArticle(
                            userId,
                            article.id,
                            article.revision,
                        )
                    ) {
                        throw articleChanged("summarized");
                    }
                    return {
                        ...summary,
                        generatedAt: this.currentDate().toISOString(),
                    };
                }
                const saved = this.database.ai.saveArticleAiSummary(
                    userId,
                    article.id,
                    article.revision,
                    { ...summary, promptVersion: version },
                );
                if (!saved) {
                    throw articleChanged("summarized");
                }
                return publicSummary(saved);
            };
            // Search results are transient. For saved results, another device must
            // not change the prompt between the check and the write.
            return useWebSearch
                ? finish()
                : writeTransaction(this.database.connection, finish);
        });
    }

    async translateArticle(
        userId: number,
        articleId: number,
        sourceKind: AiArticleSourceKind,
        credential?: AiRequestCredential,
    ): Promise<ArticleAiTranslation | null> {
        const article = this.database.ai.getArticleForAi(userId, articleId);
        if (!article) {
            return null;
        }
        const { translationLanguage: language, translationPrompt: prompt } =
            this.database.settings.getSettings(userId);
        const version = promptVersion(
            prompt,
            DEFAULT_ARTICLE_TRANSLATION_PROMPT,
            ARTICLE_TRANSLATION_PROMPT_VERSION,
        );
        const key =
            `${userId}:` +
            `${articleId}:` +
            `${article.revision}:` +
            `${sourceKind}:` +
            `${language.toLocaleLowerCase()}:` +
            `${version}`;
        const current = this.database.ai.getArticleAiTranslation(
            userId,
            article.id,
            language,
            sourceKind,
        );
        if (current?.promptVersion === version) {
            return publicTranslation(current);
        }
        return shareRequest(this.translationsInFlight, key, async () => {
            const prepared = prepareArticleTranslation(
                article,
                language,
                sourceKind,
            );
            const generated = await this.models.generate(
                userId,
                {
                    system: prompt,
                    input: prepared.input,
                    maxOutputTokens: ARTICLE_TRANSLATION_MAX_OUTPUT_TOKENS,
                    webSearch: false,
                },
                credential,
            );
            const html = renderArticleTranslation(prepared, generated.text);
            return writeTransaction(this.database.connection, () => {
                const settings = this.database.settings.findSettings(userId);
                if (!settings) {
                    return null;
                }
                requireCurrentPrompt(prompt, settings.translationPrompt);
                const saved = this.database.ai.saveArticleAiTranslation(
                    userId,
                    article.id,
                    article.revision,
                    {
                        promptVersion: version,
                        language,
                        sourceKind: prepared.sourceKind,
                        provider: generated.provider,
                        model: generated.model,
                        html,
                        usage: generated.usage,
                    },
                );
                if (!saved) {
                    throw articleChanged("translated");
                }
                return publicTranslation(saved);
            });
        });
    }
}
