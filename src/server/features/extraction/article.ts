import { Readability } from "@mozilla/readability";
import { JSDOM, VirtualConsole } from "jsdom";
import sanitizeHtml from "sanitize-html";
import { articleSerializer } from "../../content/footnotes.js";
import { cleanArticleHtml } from "../../content/html.js";
import { firstSafeImageUrl } from "../../content/images.js";
import { XMirrors } from "../../content/x-mirrors.js";
import type { PublisherClient } from "../../network/publisher.js";
import { readResponseText } from "../../network/response.js";
import { quotaMessage } from "../../quota.js";

export const MAX_EXTRACTED_ARTICLE_BYTES = 5 * 1_024 * 1_024;

export type ExtractionOutcome = {
    contentHtml: string | null;
    imageUrl: string | null;
    contentSource: "article" | null;
    status: "complete" | "failed";
    error: string | null;
};

export function extractionFailure(error: unknown): ExtractionOutcome {
    return {
        contentHtml: null,
        imageUrl: null,
        contentSource: null,
        status: "failed",
        error:
            quotaMessage(error) ??
            (error instanceof Error ? error.message : String(error)).slice(
                0,
                500,
            ),
    };
}

const articleVirtualConsole = new VirtualConsole().forwardTo(console, {
    jsdomErrors: ["not-implemented", "resource-loading", "unhandled-exception"],
});

async function readHtml(response: Response) {
    const contentType = response.headers
        .get("content-type")
        ?.split(";", 1)[0]
        ?.trim()
        .toLowerCase();
    if (
        contentType &&
        contentType !== "text/html" &&
        contentType !== "application/xhtml+xml"
    ) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(
            `The source returned ${contentType} instead of an HTML page.`,
        );
    }
    return readResponseText(
        response,
        MAX_EXTRACTED_ARTICLE_BYTES,
        "The source page is larger than the 5 MiB full-article limit.",
    );
}

export async function extractArticle(
    url: string | null,
    timeoutMs: number,
    publisher: PublisherClient,
    xMirrors = new XMirrors(),
): Promise<ExtractionOutcome> {
    if (!url) {
        return extractionFailure("This article has no source link.");
    }
    try {
        const response = await publisher.read(
            url,
            {
                accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
                signal: AbortSignal.timeout(timeoutMs),
            },
            readHtml,
        );
        if (!response.ok) {
            throw new Error(
                `The source page returned HTTP ${response.status}.`,
            );
        }
        const html = response.source;
        const dom = new JSDOM(html, {
            url: response.url,
            virtualConsole: articleVirtualConsole,
        });
        try {
            const result = new Readability(dom.window.document, {
                serializer: articleSerializer(dom.window.document),
                classesToPreserve: ["katex", "katex-display"],
            }).parse();
            if (!result?.content) {
                throw new Error(
                    "The source page did not contain readable article text.",
                );
            }
            const contentHtml = cleanArticleHtml(
                result.content,
                response.url,
                xMirrors,
            );
            const text = sanitizeHtml(contentHtml, {
                allowedTags: [],
                allowedAttributes: {},
            }).trim();
            if (!text) {
                throw new Error("The extracted article did not contain text.");
            }
            return {
                contentHtml,
                imageUrl: firstSafeImageUrl(contentHtml, response.url),
                contentSource: "article",
                status: "complete",
                error: null,
            };
        } finally {
            dom.window.close();
        }
    } catch (error) {
        return extractionFailure(error);
    }
}
