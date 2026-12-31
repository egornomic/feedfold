import { z } from "zod";
import { AI_PROMPT_MAX_LENGTH } from "../ai-prompts.js";
import {
    ARTICLE_ORDERINGS,
    ARTICLE_SEARCH_MAX_LENGTH,
    DUPLICATE_ARTICLE_WINDOW_DAYS,
    type DuplicateArticleWindowDays,
    FEED_POLL_INTERVAL_MINUTES,
    type FeedPollIntervalMinutes,
    MARK_READ_AGE_DAYS,
    MARK_READ_BATCH_SIZE,
    MAX_ARTICLE_PAGE_SIZE,
} from "../types.js";

export const resourceId = z.number().int().positive();
const nullableId = resourceId.nullable();
const httpUrl = z
    .string()
    .trim()
    .min(1)
    .refine((value) => {
        try {
            const url = new URL(value);
            return url.protocol === "http:" || url.protocol === "https:";
        } catch {
            return false;
        }
    }, "Enter a URL that begins with http:// or https://.");
const selector = z.string().trim().min(1).max(2_000);
const webFeedConfig = z
    .object({
        pageUrl: httpUrl,
        selectors: z
            .object({
                item: selector,
                title: selector,
                link: selector,
                date: selector.nullable(),
                author: selector.nullable(),
                summary: selector.nullable(),
                image: selector.nullable(),
            })
            .strict(),
    })
    .strict();
const feedFields = z
    .object({
        title: z.string().trim().min(1).max(300).exactOptional(),
        feedUrl: httpUrl,
        siteUrl: httpUrl.nullable().exactOptional(),
        folderId: nullableId.exactOptional(),
    })
    .strict();
const xPosts = z.strictObject({
    includeReplies: z.boolean(),
    includeRetweets: z.boolean(),
});
const ordering = z.enum(ARTICLE_ORDERINGS);
const sortDirection = z.enum(["newest", "oldest"]);
const promptFields = {
    name: z.string().trim().min(1).max(80),
    prompt: z.string().trim().min(1).max(AI_PROMPT_MAX_LENGTH),
};
const customPrompt = z.strictObject({ id: z.uuid(), ...promptFields });
const promptChange = z.union([
    z.strictObject({ add: customPrompt }),
    z.strictObject({ edit: customPrompt, ...promptFields }),
    z.strictObject({ remove: customPrompt }),
]);
const folderFields = z
    .object({
        name: z.string().trim().min(1).max(200),
        parentId: nullableId.exactOptional(),
        position: z.number().int().min(0).exactOptional(),
        ordering: ordering.nullable().exactOptional(),
        sortDirection: sortDirection.nullable().exactOptional(),
    })
    .strict();
const ruleFields = z
    .object({
        name: z.string().trim().min(1).max(200),
        feedId: nullableId.exactOptional(),
        folderId: nullableId.exactOptional(),
        conditions: z
            .array(
                z.discriminatedUnion("field", [
                    z.strictObject({
                        field: z.enum([
                            "title",
                            "author",
                            "summary",
                            "content",
                            "media",
                            "any",
                        ]),
                        pattern: z.string().trim().min(1).max(500),
                    }),
                    z.strictObject({
                        field: z.literal("paragraph"),
                        pattern: z.string().trim().min(1).max(500),
                        wholeWords: z.boolean(),
                        target: z.enum(["paragraph", "section"]),
                    }),
                ]),
            )
            .min(1)
            .refine(
                (conditions) =>
                    conditions.length === 1 ||
                    conditions.every(({ field }) => field !== "paragraph"),
                "Use one word or phrase per content rule.",
            ),
        conditionOperator: z.enum(["and", "or"]),
        action: z.enum(["hide", "keep", "mark_read", "hide_content"]),
        enabled: z.boolean().exactOptional(),
    })
    .strict();
const aiProvider = z.enum(["gemini", "openai", "anthropic"]);
const aiRequestCredential = z
    .object({
        provider: aiProvider,
        apiKey: z.string().trim().min(1).max(10_000),
    })
    .strict();
const articleFilters = z
    .object({
        state: z.enum(["all", "unread", "read", "saved", "hidden"]),
        feedId: resourceId.exactOptional(),
        folderId: resourceId.exactOptional(),
        search: z
            .string()
            .trim()
            .max(ARTICLE_SEARCH_MAX_LENGTH)
            .exactOptional(),
    })
    .strict();
const olderArticles = articleFilters.extend({
    olderThan: z.iso.datetime({ precision: 3 }),
    confirmedCount: z.number().int().positive(),
});

const pageLimit = z.number().int().min(1).max(MAX_ARTICLE_PAGE_SIZE);
const articleList = articleFilters.extend({
    state: articleFilters.shape.state.default("unread"),
    groupBy: z.literal("feed").exactOptional(),
    limit: pageLimit.exactOptional(),
    anchorId: resourceId.exactOptional(),
});
const openList = articleList.extend({
    previousSnapshot: z.uuid().exactOptional(),
});
const continuation = z.strictObject({
    cursor: z.string(),
    through: z.literal("story").exactOptional(),
});
export const inputs = {
    url: z.object({ url: httpUrl }).strict(),
    articles: z
        .union([continuation, openList])
        .refine(
            (request) =>
                !("cursor" in request) ||
                /^[0-9a-f-]{36}\.[0-9a-f]{8}$/.test(request.cursor),
            "This article page has expired. Reload the list.",
        ),
    updateArticleState: z
        .object({
            isRead: z.boolean().exactOptional(),
            isSaved: z.boolean().exactOptional(),
        })
        .strict()
        .refine(
            (state) =>
                state.isRead !== undefined || state.isSaved !== undefined,
            "Choose whether to update read state or saved state.",
        ),
    previewMarkRead: articleFilters.extend({
        olderThanDays: z.literal(MARK_READ_AGE_DAYS, {
            error: "Choose one of the available age thresholds.",
        }),
    }),
    markRead: z.union([
        z
            .object({
                articleIds: z.array(resourceId).max(MARK_READ_BATCH_SIZE),
                opened: z.literal(true).exactOptional(),
            })
            .strict(),
        olderArticles,
    ]),
    summarizeArticle: z
        .object({
            promptId: z.uuid().nullable(),
            regenerate: z.boolean(),
            credential: aiRequestCredential.exactOptional(),
        })
        .strict(),
    translateArticle: z
        .object({
            sourceKind: z.enum(["full", "feed", "excerpt"]),
            credential: aiRequestCredential.exactOptional(),
        })
        .strict(),
    refresh: z
        .object({ feedIds: z.array(resourceId).max(1_000).exactOptional() })
        .strict(),
    createFeed: z.discriminatedUnion("sourceKind", [
        feedFields.extend({
            sourceKind: z.literal("published"),
            paused: z.boolean().exactOptional(),
            xPosts: xPosts.exactOptional(),
            includeShorts: z.boolean().exactOptional(),
        }),
        feedFields.extend({
            sourceKind: z.literal("web"),
            webConfig: webFeedConfig,
        }),
    ]),
    updateFeed: feedFields.exactPartial().extend({
        paused: z.boolean().exactOptional(),
        sortDirection: sortDirection.nullable().exactOptional(),
        xPosts: xPosts.exactOptional(),
        includeShorts: z.boolean().exactOptional(),
    }),
    updateWebFeedSelection: z.object({ config: webFeedConfig }).strict(),
    createFolder: folderFields,
    updateFolder: folderFields.exactPartial(),
    previewRule: ruleFields
        .pick({
            feedId: true,
            folderId: true,
            conditions: true,
            conditionOperator: true,
        })
        .required()
        .extend({
            ruleId: resourceId.exactOptional(),
            cursor: z
                .object({ feedId: resourceId, articleId: resourceId })
                .strict()
                .exactOptional(),
        }),
    createRule: ruleFields.extend({
        shortsDefault: z.literal(true).exactOptional(),
    }),
    updateRule: ruleFields.exactPartial(),
    updateSettings: z
        .object({
            ordering: ordering.exactOptional(),
            sortDirection: sortDirection.exactOptional(),
            groupRelatedArticles: z.boolean().exactOptional(),
            pollIntervalMinutes: z
                .custom<FeedPollIntervalMinutes>(
                    (value) =>
                        typeof value === "number" &&
                        FEED_POLL_INTERVAL_MINUTES.includes(
                            value as FeedPollIntervalMinutes,
                        ),
                    "Choose 5, 10, or 30 minutes, or 3, 6, or 12 hours.",
                )
                .exactOptional(),
            duplicateArticleWindowDays: z
                .custom<DuplicateArticleWindowDays>(
                    (value) =>
                        typeof value === "number" &&
                        DUPLICATE_ARTICLE_WINDOW_DAYS.includes(
                            value as DuplicateArticleWindowDays,
                        ),
                    "Choose 1, 7, or 30 days.",
                )
                .exactOptional(),
            singleKeyShortcuts: z.boolean().exactOptional(),
            markReadOnScroll: z.boolean().exactOptional(),
            showYouTubeDescriptions: z.boolean().exactOptional(),
            translationLanguage: z
                .string()
                .trim()
                .min(1)
                .max(80)
                .exactOptional(),
            summaryPrompt: z
                .string()
                .trim()
                .min(1)
                .max(AI_PROMPT_MAX_LENGTH)
                .exactOptional(),
            translationPrompt: z
                .string()
                .trim()
                .min(1)
                .max(AI_PROMPT_MAX_LENGTH)
                .exactOptional(),
            customPromptChanges: z.array(promptChange).exactOptional(),
        })
        .strict(),
    aiFeature: z.literal("article_summary"),
    aiProvider,
    updateAiFeature: z
        .object({
            provider: aiProvider,
            model: z.string().trim().min(1).max(200).exactOptional(),
        })
        .strict(),
    saveAiProviderKey: z
        .object({ apiKey: z.string().trim().min(1).max(10_000) })
        .strict(),
    saveBrowserAiKey: z
        .object({
            encryptedApiKey: z
                .string()
                .max(20_000)
                .regex(/^browser-v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{23,}$/),
        })
        .strict(),
    importOpml: z.object({ opml: z.string().min(1) }).strict(),
};

export type FeedInput = z.input<typeof inputs.createFeed>;
export type PublishedFeedInput = Omit<
    Extract<FeedInput, { sourceKind: "published" }>,
    "sourceKind"
>;
export type FeedUpdateInput = z.input<typeof inputs.updateFeed>;
export type CustomPromptChange = z.input<typeof promptChange>;
export type FolderInput = z.input<typeof inputs.createFolder>;
export type RuleInput = z.input<typeof inputs.createRule>;
export type ArticleFilters = z.output<typeof articleFilters>;
export type ArticleQuery = z.output<typeof articleList>;
export type ArticleListRequest = z.output<typeof openList>;
export type ArticleContinuation = z.output<typeof continuation>;
export type ArticlePageRequest = z.output<typeof inputs.articles>;
