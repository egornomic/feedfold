import assert from "node:assert/strict";
import type Sqlite from "better-sqlite3";
import type { RuleInput } from "../../../shared/api/inputs.js";
import type { ApiInput } from "../../../shared/api/operations.js";
import { previewRule } from "../../../shared/rule-matching.js";
import type { Rule } from "../../../shared/rules.js";
import {
    assertRuleAction,
    ruleDefinitionChanges,
} from "../../../shared/rules.js";
import { hideShortsRule, isShortsRule } from "../../../shared/youtube.js";
import { InvalidRequestError } from "../../errors.js";
import { now, writeTransaction } from "../../sqlite.js";
import { RuleMatches } from "./matches.js";
import {
    type CountedRule,
    mapRule,
    RuleArticles,
    rulesWithCounts,
} from "./queries.js";

export class RuleRepository {
    private readonly articles: RuleArticles;
    readonly matches: RuleMatches;

    constructor(private readonly sqlite: Sqlite.Database) {
        this.articles = new RuleArticles(sqlite);
        this.matches = new RuleMatches(sqlite, this.articles);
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
            this.articles.forRule(userId, input, "preview"),
            input,
            (row) => this.articles.read(row),
        );
    }

    createRule(userId: number, input: RuleInput): Rule {
        return writeTransaction(this.sqlite, () =>
            this.insertRule(userId, input, "reader"),
        );
    }

    // Setup can run in more than one tab. Check and write in one transaction.
    // A folder filter is an explicit choice on connecting YouTube. Setup must
    // also respect a reader who previously disabled the library-wide default.
    ensureShortsRule(userId: number, folderId: number | null): Rule {
        return writeTransaction(this.sqlite, () => {
            const existing = this.listRules(userId).find(
                (rule) =>
                    (folderId === null || rule.enabled) &&
                    isShortsRule(rule, folderId),
            );
            if (existing) {
                return existing;
            }
            if (folderId !== null) {
                const retained = this.sqlite
                    .prepare<[number, number], { id: number }>(
                        "SELECT id FROM rules WHERE user_id = ? AND folder_id = ? AND owner = 'youtube' AND enabled = 0",
                    )
                    .get(userId, folderId);
                if (retained) {
                    const rule = this.updateRule(userId, retained.id, {
                        enabled: true,
                    });
                    assert(rule, "The retained rule is missing");
                    return rule;
                }
            }
            return this.insertRule(
                userId,
                hideShortsRule(folderId),
                folderId === null ? "setup" : "youtube",
            );
        });
    }

    private insertRule(
        userId: number,
        input: RuleInput,
        owner: "reader" | "setup" | "youtube",
    ): Rule {
        this.assertRuleScope(userId, input.feedId, input.folderId);
        assertRuleAction(input, InvalidRequestError);
        const timestamp = now();
        const result = this.sqlite
            .prepare(
                `INSERT INTO rules (
           user_id, name, feed_id, folder_id, conditions_json, condition_operator, action, enabled,
           owner, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
                owner,
                timestamp,
                timestamp,
            );
        const id = Number(result.lastInsertRowid);
        this.matches.applyRule(id);
        const rule = this.getRule(userId, id);
        assert(rule, "The new rule is missing");
        return rule;
    }

    updateRule(
        userId: number,
        id: number,
        input: Partial<RuleInput>,
    ): Rule | null {
        return writeTransaction(this.sqlite, () => {
            const existing = this.getRule(userId, id);
            if (!existing) {
                return null;
            }
            const next = { ...existing, ...input };
            const customized = ruleDefinitionChanges(existing, next) !== null;
            this.assertRuleScope(userId, next.feedId, next.folderId);
            assertRuleAction(next, InvalidRequestError);
            this.sqlite
                .prepare(
                    `UPDATE rules
         SET name = ?, feed_id = ?, folder_id = ?, conditions_json = ?, condition_operator = ?,
             action = ?, enabled = ?, owner = CASE WHEN ? THEN 'reader' ELSE owner END, updated_at = ?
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
                    Number(customized),
                    now(),
                    id,
                    userId,
                );
            if (customized || next.enabled !== existing.enabled) {
                this.matches.applyRule(id);
            }
            return this.getRule(userId, id);
        });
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
                "DELETE FROM rules WHERE user_id = ? AND owner = 'youtube'",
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
}
