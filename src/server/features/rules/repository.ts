import assert from "node:assert/strict";
import type Sqlite from "better-sqlite3";
import type { ApiInput } from "../../../shared/api/operations.js";
import {
    assertRuleAction,
    previewRule,
    type RuleArticle,
    ruleBehaviorChanged,
    ruleMatcher,
} from "../../../shared/article-rules.js";
import type {
    Article,
    Rule,
    RuleAction,
    RuleCondition,
    RuleConditionOperator,
} from "../../../shared/types.js";
import { InvalidRequestError } from "../../errors.js";
import {
    nextIdSql,
    now,
    parseArticleMedia,
    type Row,
    toBoolean,
} from "../shared.js";

const folderTree = `WITH RECURSIVE folder_tree(id) AS (
    SELECT id FROM folders WHERE id = ? AND user_id = ?
    UNION ALL
    SELECT folders.id FROM folders JOIN folder_tree ON folders.parent_id = folder_tree.id
    WHERE folders.user_id = ?
)`;

function ruleArticle(
    article: Row,
    loadContent: RuleArticle["loadContent"],
): RuleArticle {
    return {
        loadContent,
        title: String(article.title ?? ""),
        author: String(article.author ?? ""),
        summary: String(article.summary ?? ""),
        feed_text: String(article.feed_text ?? ""),
        content_text: String(article.content_text ?? ""),
        media: parseArticleMedia(article.media_json ?? null),
    };
}

type ApplyRule = (
    feedId: number,
    articleId: number,
    matchesOnly?: boolean,
) => void;

export class RuleRepository {
    private readonly findArticle;
    private readonly findContent;
    private readonly inFolder;
    private readonly findRule;
    private readonly deleteMatch;
    private readonly insertMatch;
    private readonly markRead;

    constructor(private readonly sqlite: Sqlite.Database) {
        this.findContent = sqlite.prepare<
            [number],
            Pick<Article, "feedContentHtml" | "contentHtml">
        >(
            "SELECT feed_content_html AS feedContentHtml, content_html AS contentHtml FROM articles WHERE id = ?",
        );
        // Preparing these per article exhausts memory during a full rule rebuild.
        this.findArticle = sqlite.prepare(
            `SELECT article_search.*, articles.media_json, feeds.id AS feedId,
                    feeds.folder_id, feeds.user_id AS userId
             FROM feed_articles
             JOIN articles ON articles.id = feed_articles.article_id
             JOIN article_search ON article_search.rowid = articles.id
             JOIN feeds ON feeds.id = feed_articles.feed_id
             WHERE articles.id = ? AND feeds.id = ?`,
        );
        this.inFolder = sqlite.prepare(
            `${folderTree}
             SELECT 1 FROM folder_tree WHERE id = ?`,
        );
        this.findRule = sqlite.prepare("SELECT * FROM rules WHERE id = ?");
        this.deleteMatch = sqlite.prepare(
            "DELETE FROM article_rule_matches WHERE feed_id = ? AND article_id = ? AND rule_id = ?",
        );
        this.insertMatch = sqlite.prepare(
            `INSERT OR IGNORE INTO article_rule_matches (feed_id, article_id, rule_id)
             VALUES (?, ?, ?)`,
        );
        this.markRead = sqlite.prepare(
            "UPDATE feed_articles SET is_read = 1 WHERE feed_id = ? AND article_id = ?",
        );
    }

    private loadContent(articleId: number) {
        const content = this.findContent.get(articleId);
        assert(content, "The article is missing");
        return content;
    }

    listRules(userId: number): Rule[] {
        const rows = this.sqlite
            .prepare(
                `SELECT id, name, feed_id AS feedId, folder_id AS folderId,
                conditions_json AS conditionsJson, condition_operator AS conditionOperator, action,
                enabled, (SELECT COUNT(*) FROM article_rule_matches
                          WHERE rule_id = rules.id) AS matchedCount,
                created_at AS createdAt, updated_at AS updatedAt
         FROM rules WHERE user_id = ? ORDER BY created_at DESC, id DESC`,
            )
            .all(userId) as Row[];
        return rows.map(
            (row): Rule => ({
                id: Number(row.id),
                name: String(row.name),
                feedId: row.feedId === null ? null : Number(row.feedId),
                folderId: row.folderId === null ? null : Number(row.folderId),
                conditions: JSON.parse(
                    String(row.conditionsJson),
                ) as RuleCondition[],
                conditionOperator:
                    row.conditionOperator as RuleConditionOperator,
                action: row.action as RuleAction,
                enabled: toBoolean(row.enabled),
                matchedCount: Number(row.matchedCount),
                createdAt: String(row.createdAt),
                updatedAt: String(row.updatedAt),
            }),
        );
    }

    getRule(userId: number, id: number): Rule | null {
        return this.listRules(userId).find((rule) => rule.id === id) ?? null;
    }

    previewRule(userId: number, input: ApiInput<"previewRule">) {
        this.assertRuleScope(userId, input.feedId, input.folderId);
        const filters = ["feeds.user_id = ?"];
        const values = [userId];
        if (input.cursor) {
            filters.push("(feeds.id, feed_articles.article_id) >= (?, ?)");
            values.push(input.cursor.feedId, input.cursor.articleId);
        }
        if (input.feedId !== null) {
            filters.push("feeds.id = ?");
            values.push(input.feedId);
        }
        if (input.folderId !== null) {
            filters.push(
                `feeds.folder_id IN (${folderTree} SELECT id FROM folder_tree)`,
            );
            values.push(input.folderId, userId, userId);
        }

        // Leave article bodies in SQLite for title, author and media rules.
        const fields = new Set(input.conditions.map(({ field }) => field));
        const content =
            fields.has("content") ||
            fields.has("any") ||
            fields.has("paragraph");
        const rows = this.sqlite
            .prepare(
                `SELECT articles.id, feeds.id AS feedId, feeds.title AS feedTitle, article_search.title,
                    article_search.author, article_search.summary
                    ${content ? ", article_search.feed_text, article_search.content_text" : ""}
                    ${fields.has("media") ? ", articles.media_json" : ""}
             FROM feeds
             JOIN feed_articles ON feed_articles.feed_id = feeds.id
             JOIN articles ON articles.id = feed_articles.article_id
             JOIN article_search ON article_search.rowid = articles.id
             WHERE ${filters.join(" AND ")}
             ORDER BY feeds.id, feed_articles.article_id`,
            )
            .iterate(...values) as Iterable<
            Row &
                Pick<Article, "id" | "title" | "feedTitle"> & { feedId: number }
        >;
        return previewRule(rows, input, (row) =>
            ruleArticle(row, () => this.loadContent(row.id)),
        );
    }

    createRule(
        userId: number,
        input: {
            name: string;
            feedId?: number | null;
            folderId?: number | null;
            conditions: RuleCondition[];
            conditionOperator: RuleConditionOperator;
            action: RuleAction;
            enabled?: boolean;
        },
    ): Rule {
        return this.sqlite.transaction(() => {
            this.assertRuleScope(userId, input.feedId, input.folderId);
            assertRuleAction(input, InvalidRequestError);
            const timestamp = now();
            const result = this.sqlite
                .prepare(
                    `INSERT INTO rules (
           id, user_id, name, feed_id, folder_id, conditions_json, condition_operator, action, enabled,
           created_at, updated_at
         ) VALUES (${nextIdSql("rules")}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(
                    userId,
                    input.name,
                    input.feedId ?? null,
                    input.folderId ?? null,
                    JSON.stringify(input.conditions),
                    input.conditionOperator,
                    input.action,
                    (input.enabled ?? true) ? 1 : 0,
                    timestamp,
                    timestamp,
                );
            const id = Number(result.lastInsertRowid);
            this.reapplyRule(id);
            const rule = this.getRule(userId, id);
            assert(rule, "The new rule is missing");
            return rule;
        })();
    }

    updateRule(
        userId: number,
        id: number,
        input: Partial<{
            name: string;
            feedId: number | null;
            folderId: number | null;
            conditions: RuleCondition[];
            conditionOperator: RuleConditionOperator;
            action: RuleAction;
            enabled: boolean;
        }>,
    ): Rule | null {
        return this.sqlite.transaction(() => {
            const existing = this.getRule(userId, id);
            if (!existing) {
                return null;
            }
            const feedId =
                input.feedId === undefined ? existing.feedId : input.feedId;
            const folderId =
                input.folderId === undefined
                    ? existing.folderId
                    : input.folderId;
            this.assertRuleScope(userId, feedId, folderId);
            assertRuleAction({ ...existing, ...input }, InvalidRequestError);
            this.sqlite
                .prepare(
                    `UPDATE rules
         SET name = ?, feed_id = ?, folder_id = ?, conditions_json = ?, condition_operator = ?,
             action = ?, enabled = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
                )
                .run(
                    input.name ?? existing.name,
                    feedId,
                    folderId,
                    JSON.stringify(input.conditions ?? existing.conditions),
                    input.conditionOperator ?? existing.conditionOperator,
                    input.action ?? existing.action,
                    (input.enabled ?? existing.enabled) ? 1 : 0,
                    now(),
                    id,
                    userId,
                );
            if (ruleBehaviorChanged(existing, input)) {
                this.reapplyRule(id);
            }
            return this.getRule(userId, id);
        })();
    }

    deleteRule(userId: number, id: number): boolean {
        return (
            this.sqlite
                .prepare("DELETE FROM rules WHERE id = ? AND user_id = ?")
                .run(id, userId).changes > 0
        );
    }

    private assertRuleScope(
        userId: number,
        feedId: number | null | undefined,
        folderId: number | null | undefined,
    ): void {
        if (feedId && folderId) {
            throw new InvalidRequestError(
                "Choose either one feed or one folder for this rule.",
            );
        }
        if (
            feedId !== null &&
            feedId !== undefined &&
            !this.sqlite
                .prepare("SELECT 1 FROM feeds WHERE id = ? AND user_id = ?")
                .get(feedId, userId)
        ) {
            throw new InvalidRequestError(
                "That feed or folder no longer exists. Reload and try again.",
            );
        }
        if (
            folderId !== null &&
            folderId !== undefined &&
            !this.sqlite
                .prepare("SELECT 1 FROM folders WHERE id = ? AND user_id = ?")
                .get(folderId, userId)
        ) {
            throw new InvalidRequestError(
                "That feed or folder no longer exists. Reload and try again.",
            );
        }
    }

    rebuildMatches(): void {
        const ids = this.sqlite
            .prepare("SELECT id FROM rules")
            .pluck()
            .all() as number[];
        for (const id of ids) {
            this.reapplyRule(id, "matchesOnly");
        }
    }

    private reapplyRule(
        ruleId: number,
        mode: "apply" | "matchesOnly" | "reconcile" = "apply",
        feedId?: number,
    ): void {
        if (mode !== "reconcile") {
            this.sqlite
                .prepare("DELETE FROM article_rule_matches WHERE rule_id = ?")
                .run(ruleId);
        }
        const rows = this.sqlite
            .prepare(
                `SELECT feed_articles.article_id AS id, feeds.id AS feedId
                 FROM feed_articles
                 JOIN feeds ON feeds.id = feed_articles.feed_id
                 JOIN rules ON rules.user_id = feeds.user_id
                 WHERE rules.id = ? AND (? IS NULL OR feeds.id = ?)
                   AND (rules.feed_id IS NULL OR rules.feed_id = feeds.id)`,
            )
            .all(ruleId, feedId ?? null, feedId ?? null) as Array<{
            id: number;
            feedId: number;
        }>;
        const apply = this.prepareRule(ruleId);
        for (const row of rows) {
            apply(row.feedId, row.id, mode === "matchesOnly");
        }
    }

    recomputeRulesForArticle(articleId: number): void {
        this.recomputeRulesForArticles([articleId]);
    }

    recomputeRulesForArticles(articleIds: Iterable<number>): void {
        this.recomputeRules(articleIds);
    }

    recomputeRulesForFeedArticles(
        userId: number,
        feedId: number,
        articleIds: Iterable<number>,
    ): void {
        this.recomputeRules(articleIds, { userId, feedId });
    }

    recomputeFolderRules(userId: number, feedId?: number): void {
        const ids = this.sqlite
            .prepare(
                "SELECT id FROM rules WHERE user_id = ? AND folder_id IS NOT NULL",
            )
            .pluck()
            .all(userId) as number[];
        for (const id of ids) {
            this.reapplyRule(id, "reconcile", feedId);
        }
    }

    private recomputeRules(
        articleIds: Iterable<number>,
        scope?: { userId: number; feedId: number },
    ): void {
        const deliveries = this.sqlite.prepare(
            `SELECT rules.id, feeds.id AS feedId
             FROM rules
             JOIN feeds ON feeds.user_id = rules.user_id
             JOIN feed_articles ON feed_articles.feed_id = feeds.id
             WHERE feed_articles.article_id = ?
             ${scope ? "AND feeds.user_id = ? AND feeds.id = ?" : ""}`,
        );
        const prepared = new Map<number, ApplyRule>();
        const filters = scope ? [scope.userId, scope.feedId] : [];
        for (const articleId of articleIds) {
            const matches = deliveries.all(articleId, ...filters) as Array<{
                id: number;
                feedId: number;
            }>;
            for (const { id, feedId } of matches) {
                let apply = prepared.get(id);
                if (!apply) {
                    apply = this.prepareRule(id);
                    prepared.set(id, apply);
                }
                apply(feedId, articleId);
            }
        }
    }

    private getArticleInRuleScope(
        rule: Row,
        feedId: number,
        articleId: number,
    ): RuleArticle | null {
        const article = this.findArticle.get(articleId, feedId) as
            | Row
            | undefined;
        if (!article) {
            return null;
        }
        if (Number(rule.user_id) !== Number(article.userId)) {
            return null;
        }
        if (
            rule.feed_id !== null &&
            Number(rule.feed_id) !== Number(article.feedId)
        ) {
            return null;
        }
        if (rule.folder_id !== null) {
            const inScope = this.inFolder.get(
                rule.folder_id,
                rule.user_id,
                rule.user_id,
                article.folder_id,
            );
            if (!inScope) {
                return null;
            }
        }
        return ruleArticle(article, () => this.loadContent(articleId));
    }

    private prepareRule(ruleId: number): ApplyRule {
        const rule = this.findRule.get(ruleId) as Row;
        const matches = ruleMatcher({
            conditions: JSON.parse(
                String(rule.conditions_json),
            ) as RuleCondition[],
            conditionOperator: rule.condition_operator as RuleConditionOperator,
        });
        return (feedId, articleId, matchesOnly = false) => {
            const article = this.getArticleInRuleScope(rule, feedId, articleId);
            if (!article || !matches(article)) {
                this.deleteMatch.run(feedId, articleId, ruleId);
                return;
            }
            // Keep existing matches so a refresh or move respects manual unread choices.
            const inserted = this.insertMatch.run(feedId, articleId, ruleId);
            if (inserted.changes === 0 || matchesOnly) {
                return;
            }
            if (rule.enabled === 1 && rule.action === "mark_read") {
                this.markRead.run(feedId, articleId);
            }
        };
    }
}
