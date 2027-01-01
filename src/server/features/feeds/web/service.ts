import { randomBytes, randomUUID } from "node:crypto";
import { JSDOM } from "jsdom";
import type { WebFeedConfig, WebFeedPage } from "../../../../shared/types.js";
import { BoundedMap } from "../../../bounded-map.js";
import type { PublisherPolicy } from "../../../network/publisher.js";
import type { QuotaService } from "../../../quota.js";
import { FeedReadError } from "../error.js";
import type { ParsedFeed } from "../types.js";
import {
    type LoadedWebFeedPage,
    WebFeedBrowserLoader,
    type WebFeedBrowserLoaderOptions,
} from "./browser.js";
import {
    analyzeWebFeedDocument,
    extractWebFeedSelection,
    suggestedWebFeedCandidateIds,
} from "./dom.js";
import { createWebFeedSnapshot } from "./snapshot.js";

const DEFAULT_SNAPSHOT_TTL_MS = 15 * 60 * 1_000;
const MAX_SNAPSHOTS = 100;

export interface WebFeedServiceOptions extends WebFeedBrowserLoaderOptions {
    snapshotTtlMs?: number;
    now?: () => number;
}

export interface WebFeedExtraction {
    parsed: ParsedFeed;
    matchCount: number;
    httpStatus: number | null;
}

interface StoredSnapshot {
    userId: number;
    html: string;
    expiresAt: number;
}

export class WebFeedService {
    readonly #loader: WebFeedBrowserLoader;
    readonly #snapshotTtlMs: number;
    readonly #now: () => number;
    readonly #snapshots = new BoundedMap<string, StoredSnapshot>(MAX_SNAPSHOTS);
    readonly #quotas: QuotaService | undefined;

    constructor(options: WebFeedServiceOptions = {}) {
        this.#loader = new WebFeedBrowserLoader(options);
        this.#snapshotTtlMs = options.snapshotTtlMs ?? DEFAULT_SNAPSHOT_TTL_MS;
        this.#now = options.now ?? Date.now;
        this.#quotas = options.quotas;
    }

    async #withPage<T>(
        inputUrl: string,
        config: WebFeedConfig | null,
        read: (document: Document, page: LoadedWebFeedPage) => Promise<T>,
        policy?: PublisherPolicy,
    ): Promise<T> {
        const load = () => this.#loader.load(inputUrl, config, policy);
        const page = this.#quotas
            ? await this.#quotas.runChromium(load)
            : await load();
        const dom = new JSDOM(page.html, { url: page.pageUrl });
        try {
            return await read(dom.window.document, page);
        } finally {
            dom.window.close();
        }
    }

    async analyze(
        userId: number,
        inputUrl: string,
        savedConfig: WebFeedConfig | null = null,
    ): Promise<WebFeedPage> {
        this.#quotas?.consume("web_analysis", userId);
        return this.#withPage(
            inputUrl,
            savedConfig,
            async (document, loaded) => {
                const documentAnalysis = analyzeWebFeedDocument(
                    document,
                    loaded.pageUrl,
                    savedConfig,
                );
                const candidates = await this.#loader.publicCandidates(
                    documentAnalysis.candidates,
                );
                const selectedCandidateId =
                    candidates.find(
                        ({ candidate }) =>
                            candidate.id === documentAnalysis.savedCandidateId,
                    )?.candidate.id ?? null;
                if (
                    loaded.contentError &&
                    (savedConfig ? !selectedCandidateId : !candidates.length)
                ) {
                    throw loaded.contentError;
                }
                if (!savedConfig && candidates.length === 0) {
                    if (!loaded.domContentLoaded) {
                        throw new FeedReadError(
                            "This page did not finish loading before feedfold " +
                                "could find its entries. Try again.",
                            "javascript_timeout",
                            loaded.httpStatus,
                        );
                    }
                    throw new FeedReadError(
                        "feedfold could not find a repeated group of linked " +
                            "entries on this page. Choose another page.",
                        "unsupported_content",
                        loaded.httpStatus,
                    );
                }

                const messageToken = randomBytes(24).toString("base64url");
                const snapshotId = randomUUID();
                this.#pruneSnapshots();
                this.#snapshots.set(snapshotId, {
                    userId,
                    html: createWebFeedSnapshot(
                        document,
                        candidates,
                        messageToken,
                    ),
                    expiresAt: this.#now() + this.#snapshotTtlMs,
                });
                return {
                    pageUrl: loaded.pageUrl,
                    title: loaded.title,
                    snapshotId,
                    messageToken,
                    candidates: candidates.map(({ candidate }) => candidate),
                    suggestedCandidateIds:
                        suggestedWebFeedCandidateIds(candidates),
                    selectedCandidateId,
                    savedSelectionMatched: selectedCandidateId !== null,
                };
            },
        );
    }

    async extract(
        config: WebFeedConfig,
        policy?: PublisherPolicy,
    ): Promise<WebFeedExtraction> {
        return this.#withPage(
            config.pageUrl,
            config,
            async (document, loaded) => {
                const extracted = extractWebFeedSelection(
                    document,
                    loaded.pageUrl,
                    config.selectors,
                );
                if (extracted.articles.length === 0) {
                    if (loaded.contentError) {
                        throw loaded.contentError;
                    }
                    if (!loaded.domContentLoaded) {
                        throw new FeedReadError(
                            "This page did not finish loading before feedfold " +
                                "could apply the saved selection. Try again.",
                            "javascript_timeout",
                            loaded.httpStatus,
                        );
                    }
                    throw new FeedReadError(
                        "This page has changed, so the saved selection no " +
                            "longer finds entries. Edit the page selection to " +
                            "repair the feed.",
                        "selection_broken",
                        loaded.httpStatus,
                    );
                }
                await this.#loader.validateArticleUrls(
                    extracted.articles.map((article) => article.url),
                );
                return {
                    parsed: {
                        title: loaded.title,
                        siteUrl: loaded.pageUrl,
                        articles: extracted.articles,
                    },
                    matchCount: extracted.articles.length,
                    httpStatus: loaded.httpStatus,
                };
            },
            policy,
        );
    }

    snapshot(userId: number, snapshotId: string): string {
        this.#pruneSnapshots();
        const snapshot = this.#snapshots.get(snapshotId);
        if (!snapshot || snapshot.userId !== userId) {
            throw new FeedReadError(
                "This page preview has expired. Reload the page, then choose the entries again.",
                "inaccessible",
            );
        }
        return snapshot.html;
    }

    async close(): Promise<void> {
        this.#snapshots.clear();
        await this.#loader.close();
    }

    #pruneSnapshots(): void {
        const now = this.#now();
        for (const [id, snapshot] of this.#snapshots) {
            if (snapshot.expiresAt <= now) {
                this.#snapshots.delete(id);
            }
        }
    }
}
