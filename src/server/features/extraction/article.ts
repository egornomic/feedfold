import { Readability } from "@mozilla/readability";
import { JSDOM, VirtualConsole } from "jsdom";
import sanitizeHtml from "sanitize-html";
import { articleSerializer } from "../../content/footnotes.js";
import { cleanArticleHtml } from "../../content/html.js";
import { firstSafeImageUrl } from "../../content/images.js";
import { PublisherClient } from "../../network/publisher.js";
import { readResponseText } from "../../network/response.js";
import type { ExtractionOutcome, ExtractionRecord } from "./repository.js";
import { MAX_EXTRACTED_ARTICLE_BYTES } from "./service.js";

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
    record: ExtractionRecord,
    timeoutMs = 20_000,
    publisher = new PublisherClient(),
): Promise<ExtractionOutcome> {
    if (record.url) {
        try {
            const response = await publisher.read(
                record.url,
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
                );
                if (
                    !(
                        sanitizeHtml(contentHtml, {
                            allowedTags: [],
                            allowedAttributes: {},
                        }).trim().length > 0
                    )
                ) {
                    throw new Error(
                        "The extracted article did not contain text.",
                    );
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
            return {
                contentHtml: null,
                imageUrl: null,
                contentSource: null,
                status: "failed",
                error: (error instanceof Error
                    ? error.message
                    : String(error)
                ).slice(0, 500),
            };
        }
    }

    return {
        contentHtml: null,
        imageUrl: null,
        contentSource: null,
        status: "failed",
        error: "This article has no source link.",
    };
}
