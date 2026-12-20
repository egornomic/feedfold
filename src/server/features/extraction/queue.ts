import { Readability } from "@mozilla/readability";
import { JSDOM, VirtualConsole } from "jsdom";
import sanitizeHtml from "sanitize-html";
import { articleSerializer } from "../../article-footnotes.js";
import { cleanArticleHtml } from "../../article-html.js";
import { firstSafeImageUrl } from "../../article-image.js";
import { USER_AGENT } from "../../feed-http.js";
import { readResponseText } from "../../http-response.js";
import { fetchPublic } from "../../public-network.js";
import type { ExtractionRecord } from "../shared.js";
import type { ExtractionService } from "./service.js";

const MAX_ARTICLE_BYTES = 5 * 1024 * 1024;
const articleVirtualConsole = new VirtualConsole().forwardTo(console, {
    jsdomErrors: ["not-implemented", "resource-loading", "unhandled-exception"],
});

async function cancelBody(response: Response): Promise<void> {
    if (!response.body) {
        return;
    }
    try {
        await response.body.cancel();
    } catch {
        // The extraction error remains factual even if the remote peer closes first.
    }
}

export type ExtractionOutcome = {
    contentHtml: string | null;
    imageUrl: string | null;
    contentSource: "article" | null;
    status: "complete" | "failed";
    error: string | null;
};

export async function extractArticle(
    record: ExtractionRecord,
    timeoutMs = 20_000,
    fetcher: typeof fetchPublic = fetchPublic,
): Promise<ExtractionOutcome> {
    if (record.url) {
        try {
            const response = await fetcher(record.url, {
                headers: {
                    Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
                    "User-Agent": USER_AGENT,
                },
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (!response.ok) {
                throw new Error(
                    `The source page returned HTTP ${response.status}.`,
                );
            }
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
                await cancelBody(response);
                throw new Error(
                    `The source returned ${contentType} instead of an HTML page.`,
                );
            }
            const html = await readResponseText(
                response,
                MAX_ARTICLE_BYTES,
                "The source page is larger than the 5 MiB full-article limit.",
            );
            const dom = new JSDOM(html, {
                url: response.url || record.url,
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
                    response.url || record.url,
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
                    imageUrl: firstSafeImageUrl(
                        contentHtml,
                        response.url || record.url,
                    ),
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

export class ExtractionQueue {
    private readonly pending: number[] = [];
    private readonly enqueued = new Set<number>();
    private active = 0;
    private stopped = false;
    private idleResolvers: Array<() => void> = [];

    constructor(
        private readonly extractions: ExtractionService,
        private readonly concurrency = 2,
        private readonly timeoutMs = 20_000,
        private readonly fetcher: typeof fetchPublic = fetchPublic,
    ) {}

    start(): void {
        this.refill();
    }

    enqueue(articleIds: number[]): void {
        if (this.stopped) {
            return;
        }
        for (const articleId of articleIds) {
            if (this.enqueued.has(articleId)) {
                continue;
            }
            this.enqueued.add(articleId);
            this.pending.push(articleId);
        }
        this.pump();
    }

    prioritize(articleId: number): void {
        if (this.stopped) {
            return;
        }
        const queuedIndex = this.pending.indexOf(articleId);
        if (queuedIndex >= 0) {
            this.pending.splice(queuedIndex, 1);
        } else if (this.enqueued.has(articleId)) {
            return;
        } else {
            this.enqueued.add(articleId);
        }
        this.pending.unshift(articleId);
        this.pump();
    }

    private pump(): void {
        while (
            !this.stopped &&
            this.active < this.concurrency &&
            this.pending.length > 0
        ) {
            const articleId = this.pending.shift();
            if (articleId === undefined) {
                break;
            }
            this.active += 1;
            void this.process(articleId).finally(() => {
                this.active -= 1;
                this.enqueued.delete(articleId);
                this.refill();
                this.pump();
                this.resolveIdleIfNeeded();
            });
        }
        this.resolveIdleIfNeeded();
    }

    private async process(articleId: number): Promise<void> {
        const record = this.extractions.getExtractionRecord(articleId);
        if (!record || !this.extractions.markExtractionProcessing(articleId)) {
            return;
        }
        try {
            await this.extractions.runExtraction(async () => {
                const outcome = await extractArticle(
                    record,
                    this.timeoutMs,
                    (url, options) =>
                        this.extractions.runOutbound(() =>
                            this.fetcher(url, options),
                        ),
                );
                this.extractions.completeExtraction(articleId, outcome);
            });
        } catch (error) {
            this.extractions.completeExtraction(articleId, {
                contentHtml: null,
                imageUrl: null,
                contentSource: null,
                status: "failed",
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    private refill(): void {
        if (this.stopped) {
            return;
        }
        this.enqueue(
            this.extractions
                .getPendingExtractions(100)
                .map((article) => article.id),
        );
    }

    async waitForIdle(): Promise<void> {
        if (this.pending.length === 0 && this.active === 0) {
            return;
        }
        await new Promise<void>((resolve) => this.idleResolvers.push(resolve));
    }

    async stop(): Promise<void> {
        this.stopped = true;
        this.pending.length = 0;
        await this.waitForIdle();
    }

    private resolveIdleIfNeeded(): void {
        if (this.pending.length > 0 || this.active > 0) {
            return;
        }
        const resolvers = this.idleResolvers;
        this.idleResolvers = [];
        for (const resolve of resolvers) {
            resolve();
        }
    }
}
