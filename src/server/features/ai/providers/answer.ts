import {
    AI_PROVIDER_LABELS,
    type AiGrounding,
    type AiProvider,
    type AiUsage,
} from "../../../../shared/ai.js";
import { parseHttpUrl } from "../../../../shared/article-links.js";
import { AiError } from "../errors.js";
import type { AiGenerationResult } from "../types.js";

export function refused(provider: AiProvider): never {
    throw new AiError(
        "AI_RESPONSE_REFUSED",
        422,
        `${AI_PROVIDER_LABELS[provider]} could not process this article.`,
    );
}

export function unfinished(provider: AiProvider): never {
    throw new AiError(
        "AI_PROVIDER_FAILED",
        502,
        `${AI_PROVIDER_LABELS[provider]} did not finish processing this article. Try again.`,
    );
}

export function tokenCount(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function tokenUsage(
    counts: Record<string, unknown> | null,
    previous?: AiUsage,
): AiUsage {
    function total(value: unknown, prior: number | null = null) {
        const count = tokenCount(value);
        return count === null ? prior : (prior ?? 0) + count;
    }
    return {
        inputTokens: total(counts?.input_tokens, previous?.inputTokens),
        outputTokens: total(counts?.output_tokens, previous?.outputTokens),
    };
}

export class Answer {
    private readonly sources: AiGrounding["sources"] = [];
    private readonly indices = new Map<string, number>();
    private readonly supports: AiGrounding["supports"] = [];
    private content = "";

    append(text: string) {
        const offset = this.content.length;
        this.content += text;
        return offset;
    }

    source(uri: unknown, title: unknown) {
        if (typeof uri !== "string" || typeof title !== "string") {
            return null;
        }
        if (!parseHttpUrl(uri)) {
            return null;
        }
        const existing = this.indices.get(uri);
        if (existing !== undefined) {
            return existing;
        }
        const index = this.sources.length;
        this.sources.push({ uri, title });
        this.indices.set(uri, index);
        return index;
    }

    cite(startIndex: number, endIndex: number, sourceIndices: number[]) {
        if (sourceIndices.length) {
            this.supports.push({
                startIndex,
                endIndex,
                sourceIndices: [...new Set(sourceIndices)],
            });
        }
    }

    finish(
        provider: AiProvider,
        usage: AiUsage,
        searchSuggestionsHtml: string | null = null,
    ): AiGenerationResult {
        const text = this.content.trim();
        if (!text) {
            throw new AiError(
                "AI_PROVIDER_FAILED",
                502,
                `${AI_PROVIDER_LABELS[provider]} returned an empty response. Try again.`,
            );
        }

        // Providers index the raw response. Keep each citation on the same
        // words when the reader drops leading and trailing whitespace.
        const offset = this.content.length - this.content.trimStart().length;
        const supports = this.supports.flatMap((support) => {
            const startIndex = Math.max(0, support.startIndex - offset);
            const endIndex = Math.min(text.length, support.endIndex - offset);
            return endIndex > startIndex
                ? [{ ...support, startIndex, endIndex }]
                : [];
        });
        const grounding =
            supports.length || searchSuggestionsHtml
                ? { sources: this.sources, supports, searchSuggestionsHtml }
                : null;
        return { text, usage, grounding };
    }
}
