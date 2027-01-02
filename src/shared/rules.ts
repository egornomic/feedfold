import type { Article } from "./types.js";

export const RULE_NAME_MAX_LENGTH = 200;
export const RULE_PATTERN_MAX_LENGTH = 500;
export const RULE_FIELDS = [
    "title",
    "author",
    "summary",
    "content",
    "media",
    "any",
] as const;
export const ARTICLE_ACTIONS = ["hide", "keep", "mark_read"] as const;
export const RULE_ACTIONS = [...ARTICLE_ACTIONS, "hide_content"] as const;
export const CONDITION_OPERATORS = ["and", "or"] as const;
export const CONTENT_TARGETS = ["paragraph", "section"] as const;

export type RuleField = (typeof RULE_FIELDS)[number];
export type RuleAction = (typeof RULE_ACTIONS)[number];
export type RuleConditionOperator = (typeof CONDITION_OPERATORS)[number];

export interface ArticleCondition {
    field: RuleField;
    pattern: string;
}

export interface ParagraphCondition {
    field: "paragraph";
    pattern: string;
    wholeWords: boolean;
    target: (typeof CONTENT_TARGETS)[number];
}

export type RuleCondition = ArticleCondition | ParagraphCondition;

export interface RulePreview {
    // Only the first page scans the entire selection to count matches.
    total?: number;
    matchedCount?: number;
    nextCursor?: { feedId: number; articleId: number };
    blockCount?: number;
    matches: (Pick<Article, "id" | "title" | "feedTitle"> & {
        excerpt?: string;
    })[];
}

export interface RuleScope {
    feedId: number | null;
    folderId: number | null;
}

export interface RuleDefinition extends RuleScope {
    name: string;
    conditions: RuleCondition[];
    conditionOperator: RuleConditionOperator;
    action: RuleAction;
    enabled: boolean;
}

export interface Rule extends RuleDefinition {
    id: number;
    matchedCount: number;
    createdAt: string;
    updatedAt: string;
}

export function assertRuleAction(
    { action, conditions }: Pick<Rule, "action" | "conditions">,
    RuleError: new (message: string) => Error = Error,
) {
    if (
        conditions.some(
            ({ field }) =>
                (action === "hide_content") !== (field === "paragraph"),
        )
    ) {
        throw new RuleError(
            "Choose a paragraph condition to hide content, or an article condition to filter articles.",
        );
    }
}

type Filter = Omit<RuleDefinition, "enabled" | "name">;

// Names and the enabled switch don't change what matches. A scope is one
// choice, so a change always replaces both IDs together.
export function ruleDefinitionChanges(rule: Rule, next: Filter) {
    const changes: Partial<Filter> = {};
    if (next.feedId !== rule.feedId || next.folderId !== rule.folderId) {
        changes.feedId = next.feedId;
        changes.folderId = next.folderId;
    }
    if (next.action !== rule.action) {
        changes.action = next.action;
    }
    if (next.conditionOperator !== rule.conditionOperator) {
        changes.conditionOperator = next.conditionOperator;
    }
    if (
        next.conditions.length !== rule.conditions.length ||
        next.conditions.some((condition, index) => {
            const previous = rule.conditions[index];
            return (
                condition.field !== previous?.field ||
                condition.pattern !== previous.pattern ||
                (condition.field === "paragraph" &&
                    previous.field === "paragraph" &&
                    (condition.target !== previous.target ||
                        condition.wholeWords !== previous.wholeWords))
            );
        })
    ) {
        changes.conditions = next.conditions;
    }
    return Object.keys(changes).length ? changes : null;
}

// The setup rule applies across the library. Sync creates a rule in the YouTube folder.
function shortsPattern(folderId: number | null) {
    return folderId === null ? "youtube short" : "short";
}

export function hideShortsRule(folderId: number | null): RuleDefinition {
    return {
        name: "Hide YouTube Shorts",
        feedId: null,
        folderId,
        conditions: [{ field: "media", pattern: shortsPattern(folderId) }],
        conditionOperator: "and",
        action: "hide",
        enabled: true,
    };
}

export function isShortsRule(rule: Rule, folderId: number | null): boolean {
    return (
        rule.action === "hide" &&
        rule.feedId === null &&
        rule.folderId === folderId &&
        rule.conditions.length === 1 &&
        rule.conditions[0]?.field === "media" &&
        rule.conditions[0].pattern === shortsPattern(folderId)
    );
}
