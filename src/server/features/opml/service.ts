import { generateOpml, type Opml, parseOpml } from "feedsmith";
import { inputs } from "../../../shared/api/inputs.js";
import type { ImportResult } from "../../../shared/types.js";
import { xFeedUrl, xProfileUrl } from "../../../shared/x.js";
import type { QuotaService } from "../../quota.js";
import {
    nitterBaseUrls,
    nitterTimelineUrl,
    publicXLinks,
} from "../../x-links.js";
import type { FeedService } from "../feeds/service.js";
import type { FolderService } from "../folders/service.js";

type ParsedOutline = Opml.Outline<string>;

export interface OpmlImportOutcome extends ImportResult {
    feedIds: number[];
}

export class OpmlService {
    constructor(
        private readonly feeds: FeedService,
        private readonly folders: FolderService,
        private readonly quotas: QuotaService,
    ) {}

    import(userId: number, source: string): OpmlImportOutcome {
        const document = parseOpml(source);
        const outlines = document.body?.outlines ?? [];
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
        const instances = nitterBaseUrls();
        const existingUrls = new Set(
            this.feeds
                .listOpmlFeeds(userId)
                .map(({ feedUrl }) => xFeedUrl(feedUrl, instances) ?? feedUrl),
        );
        const folders = this.folders.listOpmlFolders(userId);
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
                        const feedUrl =
                            xFeedUrl(parsed.toString(), instances) ??
                            parsed.toString();
                        if (existingUrls.has(feedUrl)) {
                            result.duplicates += 1;
                        } else {
                            const feed = this.feeds.createFeed(userId, {
                                title,
                                feedUrl,
                                siteUrl: outline.htmlUrl
                                    ? (inputs.url.shape.url.safeParse(
                                          outline.htmlUrl,
                                      ).data ?? null)
                                    : null,
                                folderId: parentId,
                            });
                            existingUrls.add(feedUrl);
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
        const folders = this.folders.listOpmlFolders(userId);
        const feeds = this.feeds.listOpmlFeeds(userId);
        const outlinesByFolder = new Map<number | null, Opml.Outline<Date>[]>();
        const children = (folderId: number | null): Opml.Outline<Date>[] => {
            const existing = outlinesByFolder.get(folderId);
            if (existing) {
                return existing;
            }
            const created: Opml.Outline<Date>[] = [];
            outlinesByFolder.set(folderId, created);
            return created;
        };

        const instances = nitterBaseUrls();
        for (const feed of feeds) {
            const xUrl = xFeedUrl(feed.feedUrl, instances);
            const profile = xUrl && xProfileUrl(xUrl);
            const siteUrl = profile ?? feed.siteUrl;
            const title =
                profile && feed.title === feed.feedUrl ? profile : feed.title;
            children(feed.folderId).push({
                text: title,
                title,
                type: "rss",
                xmlUrl: xUrl
                    ? nitterTimelineUrl(xUrl, instances[0])
                    : publicXLinks(feed.feedUrl),
                ...(siteUrl ? { htmlUrl: siteUrl } : {}),
            });
        }

        const byParent = Map.groupBy(folders, (folder) => folder.parentId);
        const buildFolder = (
            folder: (typeof folders)[number],
        ): Opml.Outline<Date> => ({
            text: folder.name,
            title: folder.name,
            outlines: [
                ...(byParent.get(folder.id) ?? []).map(buildFolder),
                ...children(folder.id),
            ],
        });

        const document: Opml.Document<Date> = {
            head: { title: "feedfold subscriptions", dateCreated: new Date() },
            body: {
                outlines: [
                    ...(byParent.get(null) ?? []).map(buildFolder),
                    ...children(null),
                ],
            },
        };
        return generateOpml(document);
    }
}
