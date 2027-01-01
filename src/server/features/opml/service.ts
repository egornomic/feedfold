import type Sqlite from "better-sqlite3";
import { type Opml, parseOpml } from "feedsmith";
import { httpUrl } from "../../../shared/api/inputs.js";
import { feedSourceKey } from "../../../shared/feed-identity.js";
import { exportOpml, type OpmlFeed } from "../../../shared/opml.js";
import type { ImportResult } from "../../../shared/types.js";
import { publicXLinks } from "../../content/x-links.js";
import { InvalidRequestError } from "../../errors.js";
import { nitterTimelineUrl, xSubscription } from "../../network/nitter.js";
import type { QuotaService } from "../../quota.js";
import { writeTransaction } from "../../sqlite.js";
import { type FeedService, publishedFeedUrl } from "../feeds/service.js";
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

function publicSubscription(feed: OpmlFeed): OpmlFeed {
    const timeline = xSubscription(feed.feedUrl);
    if (!timeline) {
        return { ...feed, feedUrl: publicXLinks(feed.feedUrl) };
    }
    return {
        ...feed,
        title: feed.title === feed.feedUrl ? timeline.profileUrl : feed.title,
        feedUrl: nitterTimelineUrl(timeline.feedUrl),
        siteUrl: timeline.profileUrl,
    };
}

export interface OpmlImportOutcome extends ImportResult {
    feedIds: number[];
}

export class OpmlService {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly feeds: FeedService,
        private readonly folders: FolderRepository,
        private readonly quotas: QuotaService,
    ) {}

    import(userId: number, source: string): OpmlImportOutcome {
        const outlines = readOutlines(source);
        this.quotas.assertOpmlUpload(source, countFeeds(outlines));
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
            const title = publicXLinks(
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
            const feedUrl = publishedFeedUrl(address.data);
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
                    subscribe(outline, publicXLinks(outline.xmlUrl), parentId);
                } else {
                    const name = publicXLinks(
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
            feeds.map(publicSubscription),
        );
    }
}
