import { type Opml, parseOpml } from "feedsmith";
import { inputs } from "../../../shared/api/inputs.js";
import { feedSourceKey } from "../../../shared/feed-identity.js";
import { exportOpml, type OpmlFeed } from "../../../shared/opml.js";
import type { ImportResult } from "../../../shared/types.js";
import {
    nitterTimelineUrl,
    publicXLinks,
    xSubscription,
} from "../../content/x-links.js";
import { InvalidRequestError } from "../../errors.js";
import type { QuotaService } from "../../quota.js";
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
        private readonly feeds: FeedService,
        private readonly folders: FolderRepository,
        private readonly quotas: QuotaService,
    ) {}

    import(userId: number, source: string): OpmlImportOutcome {
        const outlines = readOutlines(source);
        const countFeeds = (items: ParsedOutline[]): number =>
            items.reduce(
                (count, outline) =>
                    count +
                    (outline.xmlUrl ? 1 : 0) +
                    countFeeds(outline.outlines ?? []),
                0,
            );
        this.quotas.assertOpmlUpload(source, countFeeds(outlines));
        const result: OpmlImportOutcome = {
            imported: 0,
            duplicates: 0,
            failed: [],
            feedIds: [],
        };
        const subscriptions = this.feeds.publishedFeedIds(userId);
        const folders = this.folders.folderTree(userId);
        const visit = (
            outlines: ParsedOutline[],
            parentId: number | null,
        ): void => {
            for (const outline of outlines) {
                // Earlier exports can also use a URL for a feed or folder name.
                for (const key of [
                    "text",
                    "title",
                    "xmlUrl",
                    "htmlUrl",
                ] as const) {
                    if (outline[key]) {
                        outline[key] = publicXLinks(outline[key]);
                    }
                }
                if (outline.xmlUrl) {
                    const title =
                        outline.title?.trim() ||
                        outline.text?.trim() ||
                        outline.xmlUrl;
                    try {
                        const value = outline.xmlUrl;
                        const parsed = new URL(value);
                        if (
                            parsed.protocol !== "http:" &&
                            parsed.protocol !== "https:"
                        ) {
                            throw new Error(
                                "The feed URL must begin with http:// or https://.",
                            );
                        }
                        const feedUrl = publishedFeedUrl(parsed.href);
                        const key = feedSourceKey(feedUrl);
                        if (subscriptions.has(key)) {
                            result.duplicates += 1;
                        } else {
                            const feed = this.feeds.createFeed(userId, {
                                importedFrom: "opml",
                                title,
                                feedUrl,
                                siteUrl: outline.htmlUrl
                                    ? (inputs.url.shape.url.safeParse(
                                          outline.htmlUrl,
                                      ).data ?? null)
                                    : null,
                                folderId: parentId,
                            });
                            subscriptions.set(key, feed.id);
                            result.imported += 1;
                            result.feedIds.push(feed.id);
                        }
                    } catch (error) {
                        result.failed.push({
                            title,
                            url: outline.xmlUrl,
                            error:
                                error instanceof Error
                                    ? error.message
                                    : String(error),
                        });
                    }
                    if (outline.outlines?.length) {
                        visit(outline.outlines, parentId);
                    }
                    continue;
                }

                const name =
                    outline.text?.trim() || outline.title?.trim() || "Imported";
                let folder = folders.find(
                    (candidate) =>
                        candidate.name === name &&
                        candidate.parentId === parentId,
                );
                if (!folder) {
                    folder = this.folders.createFolder(userId, {
                        name,
                        parentId,
                    });
                    folders.push(folder);
                }
                if (outline.outlines?.length) {
                    visit(outline.outlines, folder.id);
                }
            }
        };

        visit(outlines, null);
        return result;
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
