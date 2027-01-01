import assert from "node:assert/strict";
import type Sqlite from "better-sqlite3";
import type { RuleInput } from "../../../shared/api/inputs.js";
import type { ApiInput } from "../../../shared/api/operations.js";
import {
    assertRuleAction,
    previewRule,
    type RuleArticle,
    ruleDefinitionChanged,
    ruleMatcher,
} from "../../../shared/article-rules.js";
import type { Article, Rule, RuleCondition } from "../../../shared/types.js";
import { InvalidRequestError } from "../../errors.js";
import { parseArticleMedia } from "../../queries/article-fields.js";
import { folderBranchSql } from "../../queries/folder-branch.js";
import { now, type Row, toBoolean } from "../../sqlite.js";

const ruleColumns = `id, name, feed_id AS feedId, folder_id AS folderId,
    conditions_json AS conditionsJson, condition_operator AS conditionOperator,
    action, enabled, created_at AS createdAt, updated_at AS updatedAt`;
const rulesWithCounts = `SELECT ${ruleColumns},
    (SELECT COUNT(DISTINCT article_id) FROM article_rule_matches WHERE rule_id = rules.id) AS matchedCount
    FROM rules WHERE user_id = ?`;

// Individual channel choices override both defaults. Synced channels follow
// the folder default. Personal rules apply to every feed in their scope.
const ruleAppliesToFeed = `rules.user_id = feeds.user_id AND (
    NOT rules.shorts_default OR feeds.youtube_shorts IS NULL
    OR (feeds.youtube_shorts = 'sync' AND rules.folder_id IS NOT NULL)
)`;

type RuleRow = Omit<Rule, "conditions" | "enabled" | "matchedCount"> & {
    conditionsJson: string;
    enabled: number;
};
type CountedRule = RuleRow & { matchedCount: number };
type ArticleRow = Row & Pick<Article, "id">;
type PreparedRule = {
    matches: ReturnType<typeof ruleMatcher>;
    folderIds: Set<number> | null;
    markRead: boolean;
};

function mapRule<T extends RuleRow>({ conditionsJson, enabled, ...rule }: T) {
    return {
        ...rule,
        conditions: JSON.parse(conditionsJson) as RuleCondition[],
        enabled: toBoolean(enabled),
    };
}

export class RuleRepository {
    private readonly findArticle;
    private readonly findContent;
    private readonly folderIds;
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
        this.findArticle = sqlite.prepare<[number], ArticleRow>(
            `SELECT articles.id, article_search.*, articles.media_json FROM articles
             JOIN article_search ON article_search.rowid = articles.id
             WHERE articles.id = ?`,
        );
        this.folderIds = sqlite
            .prepare<[{ userId: number; folderId: number }], number>(
                folderBranchSql,
            )
            .pluck();
        this.findRule = sqlite.prepare<[number], RuleRow & { userId: number }>(
            `SELECT ${ruleColumns}, user_id AS userId FROM rules WHERE id = ?`,
        );
        this.deleteMatch = sqlite.prepare(
            "DELETE FROM article_rule_matches WHERE feed_id = ? AND article_id = ? AND rule_id = ?",
        );
        this.insertMatch = sqlite.prepare(
            `INSERT INTO article_rule_matches (user_id, feed_id, article_id, rule_id)
             SELECT user_id, id, ?, ? FROM feeds WHERE id = ?
             ON CONFLICT DO NOTHING`,
        );
        this.markRead = sqlite.prepare(
            `UPDATE library_articles SET is_read = 1
             WHERE user_id = (SELECT user_id FROM feeds WHERE id = @feedId)
               AND article_id = @articleId AND is_read = 0
               AND NOT EXISTS (SELECT 1 FROM article_rule_matches
                 WHERE rule_id = @ruleId AND article_id = @articleId AND feed_id <> @feedId)`,
        );
    }

    private ruleArticle(article: ArticleRow): RuleArticle {
        let content: ReturnType<RuleArticle["loadContent"]> | undefined;
        return {
            loadContent: () => {
                content ??= this.findContent.get(article.id);
                assert(content, "The article is missing");
                return content;
            },
            title: String(article.title ?? ""),
            author: String(article.author ?? ""),
            summary: String(article.summary ?? ""),
            feed_text: String(article.feed_text ?? ""),
            content_text: String(article.content_text ?? ""),
            media: parseArticleMedia(article.media_json ?? null),
        };
    }

    listRules(userId: number): Rule[] {
        return this.sqlite
            .prepare<[number], CountedRule>(
                `${rulesWithCounts} ORDER BY created_at DESC, id DESC`,
            )
            .all(userId)
            .map(mapRule);
    }

    getRule(userId: number, id: number): Rule | null {
        const row = this.sqlite
            .prepare<[number, number], CountedRule>(
                `${rulesWithCounts} AND id = ?`,
            )
            .get(userId, id);
        return row ? mapRule(row) : null;
    }

    previewRule(userId: number, input: ApiInput<"previewRule">) {
        this.assertRuleScope(userId, input.feedId, input.folderId);
        return previewRule(
            this.ruleArticles(userId, input, "preview"),
            input,
            (row) => this.ruleArticle(row),
        );
    }

    private ruleArticles(
        userId: number,
        input: ApiInput<"previewRule">,
        mode: "preview" | "apply" = "apply",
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

    createRule(
        userId: number,
        input: RuleInput & { youtubeGenerated?: true },
    ): Rule {
        return this.sqlite.transaction(() => {
            this.assertRuleScope(userId, input.feedId, input.folderId);
            assertRuleAction(input, InvalidRequestError);
            const timestamp = now();
            const result = this.sqlite
                .prepare(
                    `INSERT INTO rules (
           user_id, name, feed_id, folder_id, conditions_json, condition_operator, action, enabled,
           shorts_default, youtube_generated, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
                    input.shortsDefault ? 1 : 0,
                    input.youtubeGenerated ? 1 : 0,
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
        input: Partial<RuleInput>,
    ): Rule | null {
        return this.sqlite.transaction(() => {
            const existing = this.getRule(userId, id);
            if (!existing) {
                return null;
            }
            const next = { ...existing, ...input };
            const customized = ruleDefinitionChanged(existing, next);
            this.assertRuleScope(userId, next.feedId, next.folderId);
            assertRuleAction(next, InvalidRequestError);
            this.sqlite
                .prepare(
                    `UPDATE rules
         SET name = ?, feed_id = ?, folder_id = ?, conditions_json = ?, condition_operator = ?,
             action = ?, enabled = ?, shorts_default = shorts_default AND ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
                )
                .run(
                    next.name,
                    next.feedId,
                    next.folderId,
                    JSON.stringify(next.conditions),
                    next.conditionOperator,
                    next.action,
                    next.enabled ? 1 : 0,
                    customized ? 0 : 1,
                    now(),
                    id,
                    userId,
                );
            if (customized || next.enabled !== existing.enabled) {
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

    deleteYouTubeRules(userId: number): void {
        this.sqlite
            .prepare(
                "DELETE FROM rules WHERE user_id = ? AND youtube_generated = 1",
            )
            .run(userId);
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
        const id = feedId ?? folderId;
        if (id === null || id === undefined) {
            return;
        }
        const table = feedId ? "feeds" : "folders";
        if (
            !this.sqlite
                .prepare(`SELECT 1 FROM ${table} WHERE id = ? AND user_id = ?`)
                .get(id, userId)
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

    private ruleForMatching(ruleId: number) {
        const row = this.findRule.get(ruleId);
        assert(row, "The rule is missing");
        const rule = mapRule(row);
        return {
            rule,
            matches: ruleMatcher(rule),
            markRead: rule.enabled && rule.action === "mark_read",
        };
    }

    private reapplyRule(
        ruleId: number,
        mode: "apply" | "matchesOnly" | "reconcile" = "apply",
        feedId?: number,
    ): void {
        const { rule, matches, markRead } = this.ruleForMatching(ruleId);
        const articles = this.ruleArticles(rule.userId, {
            ...rule,
            // The library migration rebuilds matches before channel choices exist.
            ...(mode !== "matchesOnly" && { ruleId }),
            feedId: feedId ?? rule.feedId,
        });
        // Finish reading before writing on the same connection. Keep only matching IDs.
        const matched = new Map<number, Set<number>>();
        for (const row of articles) {
            if (!matches(this.ruleArticle(row))) {
                continue;
            }
            const ids = matched.get(row.feedId) ?? new Set<number>();
            ids.add(row.id);
            matched.set(row.feedId, ids);
        }
        if (mode === "reconcile") {
            // A move must not mark an existing match read again.
            const previous = this.sqlite
                .prepare(
                    `SELECT feed_id AS feedId, article_id AS articleId
                     FROM article_rule_matches WHERE rule_id = ?
                     ${feedId === undefined ? "" : "AND feed_id = ?"}`,
                )
                .all(
                    ...(feedId === undefined ? [ruleId] : [ruleId, feedId]),
                ) as Array<{
                feedId: number;
                articleId: number;
            }>;
            for (const { feedId, articleId } of previous) {
                if (!matched.get(feedId)?.delete(articleId)) {
                    this.deleteMatch.run(feedId, articleId, ruleId);
                }
            }
        } else {
            this.sqlite
                .prepare("DELETE FROM article_rule_matches WHERE rule_id = ?")
                .run(ruleId);
        }
        const applyRead = mode !== "matchesOnly" && markRead;
        for (const [feedId, ids] of matched) {
            for (const articleId of ids) {
                this.recordMatch(ruleId, feedId, articleId, applyRead);
            }
        }
    }

    recomputeRulesForArticle(articleId: number): void {
        this.recomputeRulesForArticles([articleId]);
    }

    recomputeRulesForArticles(articleIds: Iterable<number>): void {
        this.recomputeRules(articleIds);
    }

    matchDelivery(
        userId: number,
        feedId: number,
        added: number[],
        linked: number[],
    ): void {
        if (added.length || linked.length) {
            this.recomputeRules([...added, ...linked], {
                userId,
                feedId,
                linked: new Set(linked),
            });
        }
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
        scope?: { userId: number; feedId: number; linked: ReadonlySet<number> },
    ): void {
        const deliveries = this.sqlite.prepare(
            `SELECT rules.id, feeds.id AS feedId, feeds.folder_id AS folderId,
                    previous.rule_id IS NOT NULL AS matched
             FROM rules
             JOIN feeds ON ${ruleAppliesToFeed}
             JOIN feed_articles ON feed_articles.feed_id = feeds.id
             LEFT JOIN article_rule_matches previous ON previous.feed_id = feeds.id
                 AND previous.article_id = feed_articles.article_id AND previous.rule_id = rules.id
             WHERE feed_articles.article_id = ?
               AND (rules.feed_id IS NULL OR rules.feed_id = feeds.id)
             ${scope ? "AND feeds.user_id = ? AND feeds.id = ?" : ""}`,
        );
        const prepared = new Map<number, PreparedRule>();
        const filters = scope ? [scope.userId, scope.feedId] : [];
        for (const articleId of articleIds) {
            const rows = deliveries.all(articleId, ...filters) as Array<{
                id: number;
                feedId: number;
                folderId: number | null;
                matched: number;
            }>;
            if (!rows.length) {
                continue;
            }
            // Subscribers share the article text, but each delivery has its own rules.
            const row = this.findArticle.get(articleId);
            const article = row && this.ruleArticle(row);
            for (const { id, feedId, folderId, matched } of rows) {
                let rule = prepared.get(id);
                if (!rule) {
                    rule = this.prepareRule(id);
                    prepared.set(id, rule);
                }
                const inScope =
                    !rule.folderIds ||
                    (folderId !== null && rule.folderIds.has(folderId));
                const match = inScope && article && rule.matches(article);
                if (match && !matched) {
                    this.recordMatch(
                        id,
                        feedId,
                        articleId,
                        rule.markRead && !scope?.linked.has(articleId),
                    );
                } else if (!match && matched) {
                    this.deleteMatch.run(feedId, articleId, id);
                }
            }
        }
    }

    private prepareRule(ruleId: number): PreparedRule {
        const { rule, matches, markRead } = this.ruleForMatching(ruleId);
        const { folderId, userId } = rule;
        return {
            matches,
            markRead,
            folderIds:
                folderId === null
                    ? null
                    : new Set(this.folderIds.all({ folderId, userId })),
        };
    }

    private recordMatch(
        ruleId: number,
        feedId: number,
        articleId: number,
        markRead: boolean,
    ) {
        const inserted = this.insertMatch.run(articleId, ruleId, feedId);
        if (inserted.changes && markRead) {
            this.markRead.run({ feedId, articleId, ruleId });
        }
    }
}
