import assert from "node:assert/strict";
import type Sqlite from "better-sqlite3";
import type { ApiInput } from "../../../shared/api/operations.js";
import type { RuleArticle } from "../../../shared/rule-matching.js";
import type { Rule, RuleCondition } from "../../../shared/rules.js";
import type { Article } from "../../../shared/types.js";
import { parseArticleMedia } from "../../queries/article-fields.js";
import { folderBranchSql } from "../../queries/folder-branch.js";
import { toBoolean } from "../../sqlite.js";

export const ruleColumns = `id, name, feed_id AS feedId, folder_id AS folderId,
    conditions_json AS conditionsJson, condition_operator AS conditionOperator,
    action, enabled, created_at AS createdAt, updated_at AS updatedAt`;
export const rulesWithCounts = `SELECT ${ruleColumns},
    (SELECT COUNT(DISTINCT article_id) FROM article_rule_matches WHERE rule_id = rules.id) AS matchedCount
    FROM rules WHERE user_id = ?`;

export type RuleRow = Omit<Rule, "conditions" | "enabled" | "matchedCount"> & {
    conditionsJson: string;
    enabled: number;
};
export type CountedRule = RuleRow & { matchedCount: number };
type ArticleRow = Pick<Article, "id" | "title" | "author" | "summary"> & {
    feed_text?: string;
    content_text?: string;
    media_json?: string | null;
};

export function mapRule<T extends RuleRow>({
    conditionsJson,
    enabled,
    ...rule
}: T) {
    return {
        ...rule,
        conditions: JSON.parse(conditionsJson) as RuleCondition[],
        enabled: toBoolean(enabled),
    };
}

// Individual channel choices override both defaults. Synced channels follow
// the folder default. Personal rules apply to every feed in their scope.
export const ruleAppliesToFeed = `rules.user_id = feeds.user_id AND (
    rules.owner = 'reader' OR feeds.youtube_shorts IS NULL
    OR (feeds.youtube_shorts = 'sync' AND rules.folder_id IS NOT NULL)
)`;

export class RuleArticles {
    private readonly findArticle;
    private readonly findContent;

    constructor(private readonly sqlite: Sqlite.Database) {
        this.findContent = sqlite.prepare<
            [number],
            Pick<Article, "feedContentHtml" | "contentHtml">
        >(
            "SELECT feed_content_html AS feedContentHtml, content_html AS contentHtml FROM articles WHERE id = ?",
        );
        this.findArticle = sqlite.prepare<[number], ArticleRow>(
            `SELECT articles.id, article_search.*, articles.media_json FROM articles
             JOIN article_search ON article_search.rowid = articles.id
             WHERE articles.id = ?`,
        );
    }

    get(id: number) {
        const row = this.findArticle.get(id);
        return row && this.read(row);
    }

    read(article: ArticleRow): RuleArticle {
        let content: ReturnType<RuleArticle["loadContent"]> | undefined;
        return {
            loadContent: () => {
                content ??= this.findContent.get(article.id);
                assert(content, "The article is missing");
                return content;
            },
            title: article.title,
            author: article.author ?? "",
            summary: article.summary,
            feed_text: article.feed_text ?? "",
            content_text: article.content_text ?? "",
            media: parseArticleMedia(article.media_json ?? null),
        };
    }

    forRule(
        userId: number,
        input: ApiInput<"previewRule">,
        mode: "preview" | "apply",
    ) {
        const filters = ["feeds.user_id = @userId"];
        if (input.ruleId !== undefined) {
            filters.push(
                `EXISTS (SELECT 1 FROM rules WHERE id = @ruleId AND ${ruleAppliesToFeed})`,
            );
        }
        if (input.feedId !== null) {
            filters.push("feeds.id = @feedId");
        }
        if (input.folderId !== null) {
            filters.push(`feeds.folder_id IN (${folderBranchSql})`);
        }

        // The preview counts articles. Applying the rule records every
        // matching subscription so each feed can filter independently.
        const preview = mode === "preview";
        const cursor = input.cursor
            ? "WHERE (scope.feedId,scope.articleId) >= (@startFeed,@startArticle)"
            : "";
        // Leave article bodies in SQLite for title, author and media rules.
        const fields = new Set(input.conditions.map(({ field }) => field));
        const content =
            fields.has("content") ||
            fields.has("any") ||
            fields.has("paragraph");
        return this.sqlite
            .prepare(
                `WITH scope AS (
                    SELECT feed_articles.article_id AS articleId,
                        ${preview ? "min(feeds.id)" : "feeds.id"} AS feedId
                    FROM feeds JOIN feed_articles ON feed_articles.feed_id = feeds.id
                    WHERE ${filters.join(" AND ")}
                    ${preview ? "GROUP BY feed_articles.article_id" : ""}
                 )
                 SELECT articles.id, scope.feedId, feeds.title AS feedTitle, article_search.title,
                    article_search.author, article_search.summary
                    ${content ? ", article_search.feed_text, article_search.content_text" : ""}
                    ${fields.has("media") ? ", articles.media_json" : ""}
             FROM scope
             JOIN feeds ON feeds.id = scope.feedId
             JOIN articles ON articles.id = scope.articleId
             JOIN article_search ON article_search.rowid = articles.id
             ${cursor}
             ${preview ? "ORDER BY scope.feedId, scope.articleId" : ""}`,
            )
            .iterate({
                userId,
                ruleId: input.ruleId,
                feedId: input.feedId,
                folderId: input.folderId,
                startFeed: input.cursor?.feedId,
                startArticle: input.cursor?.articleId,
            }) as Iterable<
            ArticleRow &
                Pick<Article, "title" | "feedTitle"> & { feedId: number }
        >;
    }
}
