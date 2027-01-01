import type Sqlite from "better-sqlite3";
import { type Opml, parseOpml } from "feedsmith";
import { httpUrl } from "../../../shared/api/inputs.js";
import { feedSourceKey } from "../../../shared/feed-identity.js";
import {
    exportOpml,
    type ImportResult,
    type OpmlFeed,
} from "../../../shared/opml.js";
import type { XMirrors } from "../../content/x-mirrors.js";
import { InvalidRequestError } from "../../errors.js";
import { QuotaExceededError } from "../../quota.js";
import type { ResourceQuotas } from "../../service-policy.js";
import { writeTransaction } from "../../sqlite.js";
import type { FeedService } from "../feeds/service.js";
import type { FolderRepository } from "../folders/repository.js";

type ParsedOutline = Opml.Outline<string>;

function readOutlines(source: string): ParsedOutline[] {
    try {
        return parseOpml(source).body?.outlines ?? [];
    } catch (error) {
        throw new InvalidRequestError(
            error instanceof Error ? error.message : "Invalid OPML format",
        );
    }
}

function countFeeds(items: ParsedOutline[]): number {
    return items.reduce(
        (count, item) =>
            count + (item.xmlUrl ? 1 : 0) + countFeeds(item.outlines ?? []),
        0,
    );
}

function publicSubscription(feed: OpmlFeed, xMirrors: XMirrors): OpmlFeed {
    const timeline = xMirrors.timeline(feed.feedUrl);
    if (!timeline) {
        return { ...feed, feedUrl: xMirrors.publicLinks(feed.feedUrl) };
    }
    return {
        ...feed,
        title: feed.title === feed.feedUrl ? timeline.profileUrl : feed.title,
        feedUrl: xMirrors.rssUrl(timeline.feedUrl),
        siteUrl: timeline.profileUrl,
    };
}

interface OpmlImportOutcome extends ImportResult {
    feedIds: number[];
}

export class OpmlService {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly feeds: FeedService,
        private readonly folders: FolderRepository,
        private readonly limits: Pick<
            ResourceQuotas,
            "opmlUploadBytes" | "opmlFeedsPerImport"
        >,
    ) {}

    import(userId: number, source: string): OpmlImportOutcome {
        const bytes = Buffer.byteLength(source, "utf8");
        const byteLimit = this.limits.opmlUploadBytes;
        if (byteLimit !== null && bytes > byteLimit) {
            throw new QuotaExceededError(
                `This OPML file is larger than the ${
                    byteLimit >= 1_048_576 && byteLimit % 1_048_576 === 0
                        ? `${byteLimit / 1_048_576} MiB`
                        : `${byteLimit.toLocaleString("en-US")} bytes`
                } upload limit.`,
            );
        }
        const outlines = readOutlines(source);
        const feedLimit = this.limits.opmlFeedsPerImport;
        if (feedLimit !== null && countFeeds(outlines) > feedLimit) {
            throw new QuotaExceededError(
                `An OPML file can import up to ${feedLimit} ${feedLimit === 1 ? "feed" : "feeds"}.`,
            );
        }
        // A bad subscription only affects that entry. A storage failure must
        // roll back the file, including its folders, so it can be retried.
        return writeTransaction(this.sqlite, () =>
            this.apply(userId, outlines),
        );
    }

    private apply(
        userId: number,
        outlines: ParsedOutline[],
    ): OpmlImportOutcome {
        const { xMirrors } = this.feeds;
        const subscriptions = this.feeds.publishedFeedIds(userId);
        const folders = this.folders.folderTree(userId);
        const feedIds: number[] = [];
        const failed: ImportResult["failed"] = [];
        let duplicates = 0;

        const subscribe = (
            outline: ParsedOutline,
            url: string,
            folderId: number | null,
        ) => {
            const title = xMirrors.publicLinks(
                outline.title?.trim() || outline.text?.trim() || url,
            );
            const address = httpUrl.safeParse(url);
            if (!address.success) {
                failed.push({
                    title,
                    url,
                    error:
                        address.error.issues[0]?.message ?? "Invalid feed URL.",
                });
                return;
            }
            const feedUrl = this.feeds.publishedFeedUrl(address.data);
            const key = feedSourceKey(feedUrl);
            if (subscriptions.has(key)) {
                duplicates++;
                return;
            }
            try {
                const id = this.feeds.importFeed(userId, {
                    importedFrom: "opml",
                    title,
                    feedUrl,
                    siteUrl: outline.htmlUrl
                        ? (httpUrl.safeParse(outline.htmlUrl).data ?? null)
                        : null,
                    folderId,
                });
                subscriptions.set(key, id);
                feedIds.push(id);
            } catch (error) {
                if (!(error instanceof InvalidRequestError)) {
                    throw error;
                }
                failed.push({ title, url, error: error.message });
            }
        };

        const visit = (items: ParsedOutline[], parentId: number | null) => {
            for (const outline of items) {
                let folderId = parentId;
                if (outline.xmlUrl) {
                    subscribe(
                        outline,
                        xMirrors.publicLinks(outline.xmlUrl),
                        parentId,
                    );
                } else {
                    const name = xMirrors.publicLinks(
                        outline.text?.trim() ||
                            outline.title?.trim() ||
                            "Imported",
                    );
                    let folder = folders.find(
                        (item) =>
                            item.parentId === parentId && item.name === name,
                    );
                    if (!folder) {
                        folder = this.folders.createFolder(userId, {
                            name,
                            parentId,
                        });
                        folders.push(folder);
                    }
                    folderId = folder.id;
                }
                if (outline.outlines) {
                    visit(outline.outlines, folderId);
                }
            }
        };

        visit(outlines, null);
        return { imported: feedIds.length, duplicates, failed, feedIds };
    }

    export(userId: number): string {
        const { folders, feeds } = this.feeds.subscriptionsForExport(userId);
        return exportOpml(
            "feedfold subscriptions",
            folders,
            feeds.map((feed) => publicSubscription(feed, this.feeds.xMirrors)),
        );
    }
}
