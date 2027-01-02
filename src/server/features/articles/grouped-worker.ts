import { parentPort, workerData } from "node:worker_threads";
import Sqlite from "better-sqlite3";
import type { PageOrder } from "../../../shared/reading/pages.js";
import type { FeedPreview } from "../../../shared/reading/stories.js";
import { now } from "../../sqlite.js";
import type { GroupedRequest, GroupedResult } from "./grouped-reader.js";
import { ArticleRepository } from "./repository.js";

const sqlite = new Sqlite(workerData, { readonly: true });
const version = sqlite.prepare("PRAGMA data_version").pluck();
const lastEdit = sqlite
    .prepare<[], number>("SELECT coalesce(max(version), 0) FROM headline_edits")
    .pluck();
const editedSince = sqlite
    .prepare<[number], number>(
        "SELECT article_id FROM headline_edits WHERE version > ?",
    )
    .pluck();
const nextPost = sqlite
    .prepare<[number, string], string | null>(
        `SELECT min(posted_at) FROM source_posts
           WHERE source_id IN (SELECT source_id FROM feeds WHERE user_id = ?) AND posted_at > ?`,
    )
    .pluck();

interface PreviousList {
    userId: number;
    folderId: number | undefined;
    version: number;
    at: string;
    until: string | null;
    order: PageOrder | undefined;
    lastEdit: number;
    feeds: ReadonlyMap<number, FeedPreview>;
}

// Keep positions for one list, never article text. This connection only reads,
// so every committed library change advances its SQLite data version.
let previous: PreviousList | undefined;

function prepare({ port, userId, query }: GroupedRequest) {
    const articles = new ArticleRepository(sqlite);
    const current = Number(version.get());
    const at = now();
    let sent = false;
    function send(order: PageOrder, complete = false) {
        const result: GroupedResult = { order, complete };
        if (!sent) {
            result.page = articles.listArticlePage(userId, query, order);
            sent = true;
        }
        port.postMessage(result);
    }

    const prior = previous?.userId === userId ? previous : undefined;
    if (
        prior?.order &&
        query.anchorId === undefined &&
        prior.folderId === query.folderId &&
        prior.version === current &&
        prior.at <= at &&
        (!prior.until || at < prior.until)
    ) {
        send(prior.order, true);
        return;
    }

    const feeds = new Map<number, FeedPreview>();
    const order = articles.prepareGroupedOrder(userId, query, at, {
        progress: send,
        previews: {
            previous: prior?.feeds ?? new Map(),
            edited: new Set(prior ? editedSince.all(prior.lastEdit) : []),
            current: feeds,
        },
    });
    previous = {
        userId,
        folderId: query.folderId,
        version: current,
        at,
        // A future posting date can change a feed's turn without a write.
        until: nextPost.get(userId, at) ?? null,
        order: query.anchorId === undefined ? order : undefined,
        lastEdit: lastEdit.get() ?? 0,
        feeds,
    };
    send(order, true);
}

// A refresh can commit while the reader starts scrolling. Build the first
// page and all later positions in one consistent, read-only transaction.
const read = sqlite.transaction(prepare);
parentPort?.on("message", (request: GroupedRequest) => {
    read(request);
    request.port.close();
});
