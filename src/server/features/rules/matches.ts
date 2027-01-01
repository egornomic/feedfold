import assert from "node:assert/strict";
import type Sqlite from "better-sqlite3";
import { ruleMatcher } from "../../../shared/article-rules.js";
import { folderBranchSql } from "../../queries/folder-branch.js";
import {
    mapRule,
    type RuleArticles,
    type RuleRow,
    ruleAppliesToFeed,
    ruleColumns,
} from "./queries.js";

type PreparedRule = {
    matches: ReturnType<typeof ruleMatcher>;
    folderIds: Set<number> | null;
    markRead: boolean;
};

// Match rows belong to a delivery. Read state belongs to the reader's
// article, which can arrive through more than one subscription.
export class RuleMatches {
    private readonly folderIds;
    private readonly findRule;
    private readonly deleteMatch;
    private readonly insertMatch;
    private readonly markRead;

    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly articles: RuleArticles,
    ) {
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

    rebuildMatches(): void {
        const ids = this.sqlite
            .prepare("SELECT id FROM rules")
            .pluck()
            .all() as number[];
        for (const id of ids) {
            this.applyRule(id, "matchesOnly");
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

    applyRule(
        ruleId: number,
        mode: "apply" | "matchesOnly" | "reconcile" = "apply",
        feedId?: number,
    ): void {
        const { rule, matches, markRead } = this.ruleForMatching(ruleId);
        const articles = this.articles.forRule(
            rule.userId,
            {
                ...rule,
                // The library migration rebuilds matches before channel choices exist.
                ...(mode !== "matchesOnly" && { ruleId }),
                feedId: feedId ?? rule.feedId,
            },
            "apply",
        );
        // Finish reading before writing on the same connection. Keep only matching IDs.
        const matched = new Map<number, Set<number>>();
        for (const row of articles) {
            if (!matches(this.articles.read(row))) {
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

    matchDelivery(
        userId: number,
        feedId: number,
        added: number[],
        linked: number[],
    ): void {
        if (added.length || linked.length) {
            this.updateArticles([...added, ...linked], {
                userId,
                feedId,
                linked: new Set(linked),
            });
        }
    }

    updateFolderRules(
        userId: number,
        folderIds: number[],
        feedId?: number,
    ): void {
        const ids = this.sqlite
            .prepare(
                "SELECT id FROM rules WHERE user_id = ? AND folder_id IN (SELECT value FROM json_each(?))",
            )
            .pluck()
            .all(userId, JSON.stringify(folderIds)) as number[];
        for (const id of ids) {
            this.applyRule(id, "reconcile", feedId);
        }
    }

    updateArticles(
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
            const article = this.articles.get(articleId);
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
