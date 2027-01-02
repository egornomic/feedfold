import { generateOpml, type Opml } from "feedsmith";
import type { Feed, Folder } from "./types.js";

export const OPML_FILENAME = "feedfold-subscriptions.opml";
export const OPML_MEDIA_TYPE = "text/x-opml";

export interface ImportResult {
    imported: number;
    duplicates: number;
    failed: Array<{ title: string; url: string; error: string }>;
}

export type OpmlFeed = Pick<Feed, "title" | "feedUrl" | "siteUrl" | "folderId">;
type OpmlFolder = Pick<Folder, "id" | "name" | "parentId">;

export function exportOpml(
    title: string,
    folders: OpmlFolder[],
    feeds: OpmlFeed[],
): string {
    const byParent = Map.groupBy(folders, (folder) => folder.parentId);
    const byFolder = Map.groupBy(feeds, (feed) => feed.folderId);

    function outlines(parentId: number | null): Opml.Outline<Date>[] {
        const children = (byParent.get(parentId) ?? []).map((folder) => ({
            text: folder.name,
            title: folder.name,
            outlines: outlines(folder.id),
        }));
        const subscriptions = (byFolder.get(parentId) ?? []).map((feed) => ({
            text: feed.title,
            title: feed.title,
            type: "rss",
            xmlUrl: feed.feedUrl,
            ...(feed.siteUrl && { htmlUrl: feed.siteUrl }),
        }));
        return [...children, ...subscriptions];
    }

    return generateOpml({
        head: { title, dateCreated: new Date() },
        body: { outlines: outlines(null) },
    });
}
