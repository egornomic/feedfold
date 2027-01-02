import type { ArticleQuery } from "../../../shared/api/reading-inputs.js";
import {
    articleSearchColumns,
    normalizeSearchText,
} from "../../../shared/article-search.js";
import type { OlderArticleQuery } from "../../../shared/reading/query.js";
import { folderBranchSql } from "../../queries/folder-branch.js";
import { visibleClause } from "../../queries/visibility.js";

export interface ArticleReader {
    userId: number;
    // Outside a page transaction, always evaluate the rules in the query.
    hasVisibilityRules?: boolean;
}

export function firstMembership(hasVisibilityRules: boolean) {
    if (!hasVisibilityRules) {
        return `SELECT feed_id FROM feed_articles
                WHERE user_id = library.user_id AND article_id = library.article_id
                ORDER BY feed_id LIMIT 1`;
    }
    return `SELECT feed_id FROM feed_articles JOIN feeds ON feeds.id = feed_articles.feed_id
            WHERE feed_articles.user_id = library.user_id AND article_id = library.article_id
            ORDER BY (${visibleClause}) DESC, feed_id LIMIT 1`;
}

function membershipJoin(
    query: ArticleQuery,
    anchor: number | undefined,
    page: boolean,
    hasVisibilityRules: boolean,
) {
    const saved = query.state === "saved";
    const scope: string[] = [];
    if (query.feedId !== undefined) {
        scope.push("feeds.id = @feedId");
    }
    if (query.folderId !== undefined) {
        scope.push(`feeds.folder_id IN (${folderBranchSql})`);
    }
    const scoped = scope.length > 0;
    const filterVisibility = hasVisibilityRules || query.state === "hidden";
    // With no visibility rules, the first delivery in the ownership index
    // is the preferred subscription. Detached saves still have no delivery.
    if (!scoped && !saved && !filterVisibility) {
        return `JOIN feeds ON feeds.id = (${firstMembership(hasVisibilityRules)})`;
    }
    let membership = "min(feed_articles.feed_id)";
    if (!saved && filterVisibility) {
        if (anchor !== undefined) {
            // A direct link can open a hidden item. Prefer a visible
            // delivery when the same item also matches this queue.
            membership = `coalesce(
                    min(feed_articles.feed_id) FILTER (WHERE ${visibleClause}),
                    min(feed_articles.feed_id) FILTER (WHERE feed_articles.article_id = @anchorId)
                )`;
        } else {
            scope.push(
                query.state === "hidden"
                    ? `NOT (${visibleClause})`
                    : visibleClause,
            );
        }
    }
    const scopeFilter = scope.length ? `AND ${scope.join(" AND ")}` : "";

    // Choose one matching subscription before ordering or paging. A
    // detached save needs no subscription, even if its old rules hid it.
    if (scoped && !page) {
        // Start the full query at the selected subscriptions.
        return `JOIN (
                SELECT feed_articles.article_id, ${membership} AS feed_id FROM feeds
                JOIN feed_articles ON feed_articles.feed_id = feeds.id
                WHERE feeds.user_id = @userId ${scopeFilter}
                GROUP BY feed_articles.article_id
              ) chosen ON chosen.article_id = library.article_id
              JOIN feeds ON feeds.id = chosen.feed_id`;
    }
    if (scoped || !saved) {
        return `JOIN feeds ON feeds.id = (
                SELECT ${membership} FROM feed_articles JOIN feeds ON feeds.id = feed_articles.feed_id
                WHERE feed_articles.user_id = library.user_id AND feed_articles.article_id = library.article_id
                  ${scopeFilter}
            )`;
    }
    if (query.groupBy === "feed") {
        return `LEFT JOIN feeds ON feeds.id = (${firstMembership(hasVisibilityRules)})`;
    }
    return "";
}

// The trigram index narrows a full search. LIKE preserves the same literal
// substring and case rules for short terms and for rechecking one page.
const textMatch = articleSearchColumns
    .map(
        (column) =>
            `COALESCE(${column}, '') LIKE @pattern ESCAPE '\\' COLLATE NOCASE`,
    )
    .join(" OR ");

function searchFilter(search: string, page: boolean) {
    const normalized = normalizeSearchText(search);
    const pattern = `%${normalized.replace(/[\\%_]/g, "\\$&")}%`;
    const term = normalized.split("\0", 1)[0] ?? "";
    if (!page && [...term].length >= 3) {
        return {
            sql: `articles.id IN (SELECT rowid FROM article_search
                    WHERE article_search MATCH @term AND (${textMatch}))`,
            values: { pattern, term: `"${term.replaceAll('"', '""')}"` },
        };
    }
    return {
        sql: `EXISTS (SELECT 1 FROM article_search WHERE rowid = articles.id AND (${textMatch}))`,
        values: { pattern },
    };
}

export function selectArticles(
    { userId, hasVisibilityRules = true }: ArticleReader,
    query: ArticleQuery,
    ids?: number[],
) {
    const anchor = query.state === "hidden" ? undefined : query.anchorId;
    const feed = membershipJoin(
        query,
        anchor,
        ids !== undefined,
        hasVisibilityRules,
    );
    const queueWhere: string[] = [];
    if (query.state === "saved") {
        queueWhere.push("library.saved_at IS NOT NULL");
    }
    if (query.state === "unread") {
        queueWhere.push("library.is_read = 0");
    }
    if (query.state === "read") {
        queueWhere.push("library.is_read = 1");
    }
    const search = query.search
        ? searchFilter(query.search, ids !== undefined)
        : null;
    if (search) {
        queueWhere.push(search.sql);
    }
    const filters = ["library.user_id = @userId"];
    if (ids) {
        filters.push(
            "library.article_id IN (SELECT value FROM json_each(@ids))",
        );
    }
    if (queueWhere.length) {
        const condition = queueWhere.join(" AND ");
        filters.push(
            anchor === undefined
                ? condition
                : `(${condition} OR library.article_id = @anchorId)`,
        );
    }
    return {
        feedId: feed ? "feeds.id" : "NULL",
        sql: `FROM library_articles library
            JOIN articles INDEXED BY article_stats_idx ON articles.id = library.article_id
            ${feed}
            WHERE ${filters.join(" AND ")}`,
        values: {
            userId,
            anchorId: anchor,
            feedId: query.feedId,
            folderId: query.folderId,
            ids: ids ? JSON.stringify(ids) : null,
            ...search?.values,
        },
    };
}

export function olderUnreadSelection(userId: number, query: OlderArticleQuery) {
    const { sql, values } = selectArticles({ userId }, query);
    return {
        selection: `SELECT library.article_id ${sql}
              AND library.is_read = 0 AND articles.sort_at_ms < @olderThan`,
        values: { ...values, olderThan: Date.parse(query.olderThan) },
    };
}
