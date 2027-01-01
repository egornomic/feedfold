import { articleSearchText } from "../shared/article-search.js";
import { changedFolderScopes, ruleScope } from "../shared/folder-tree.js";
import {
    previewRule,
    type RuleArticle,
    ruleMatcher,
} from "../shared/rule-matching.js";
import type { Rule, RuleScope } from "../shared/rules.js";
import { assertRuleAction, ruleDefinitionChanges } from "../shared/rules.js";
import type { Article } from "../shared/types.js";
import { hideShortsRule, isShortsRule } from "../shared/youtube.js";

import { type DemoData, type DemoHandlers, idAfter } from "./data.js";

export function searchableArticle(article: Article): RuleArticle {
    return {
        loadContent: () => article,
        title: article.title,
        author: article.author ?? "",
        summary: article.summary,
        media: article.media,
        get feed_text() {
            return articleSearchText(article.feedContentHtml);
        },
        get content_text() {
            return articleSearchText(article.contentHtml);
        },
    };
}

export function demoRules(data: DemoData) {
    let nextRuleId = idAfter(data.rules);
    for (const rule of data.rules) {
        applyReadRule(rule, data.articles);
    }

    function visibility() {
        const filters = data.rules
            .filter(
                (rule) =>
                    rule.enabled &&
                    (rule.action === "hide" || rule.action === "keep"),
            )
            .map((rule) => ({
                id: rule.id,
                action: rule.action,
                applies: matchesScope(rule),
                matches: ruleMatcher(rule),
            }));

        function hiddenRuleIds(article: Article) {
            const applicable = filters.filter((rule) => rule.applies(article));
            const values = searchableArticle(article);
            const kept = applicable.some(
                (rule) => rule.action === "keep" && rule.matches(values),
            );
            return applicable
                .filter((rule) =>
                    rule.action === "keep" ? !kept : rule.matches(values),
                )
                .map((rule) => rule.id);
        }

        function withHiddenRules(article: Article): Article {
            const ids = hiddenRuleIds(article);
            return ids.length ? { ...article, hiddenByRuleIds: ids } : article;
        }

        return { hiddenRuleIds, withHiddenRules };
    }

    function matchesScope(rule: RuleScope) {
        const applies = ruleScope(rule, data.folders);
        return (article: Article): article is Article & { feedId: number } =>
            article.feedId !== null && applies(article);
    }

    function ruleWithCount(rule: Rule): Rule {
        const applies = matchesScope(rule);
        const matches = ruleMatcher(rule);
        return {
            ...rule,
            matchedCount: data.articles.filter(
                (article) =>
                    applies(article) && matches(searchableArticle(article)),
            ).length,
        };
    }

    function applyReadRule(rule: Rule, articles: Article[]): void {
        if (!rule.enabled || rule.action !== "mark_read") {
            return;
        }
        const applies = matchesScope(rule);
        const matches = ruleMatcher(rule);
        for (const article of articles) {
            if (applies(article) && matches(searchableArticle(article))) {
                article.isRead = true;
            }
        }
    }

    function applyNewFolderRules(
        previousParentId: number | null,
        parentId: number | null,
        articles: Article[],
    ): void {
        const { entered } = changedFolderScopes(
            previousParentId,
            parentId,
            data.folders,
        );
        for (const rule of data.rules) {
            if (rule.folderId !== null && entered.includes(rule.folderId)) {
                applyReadRule(rule, articles);
            }
        }
    }

    const handlers = {
        rules: () => ({
            rules: data.rules.map((rule) => ruleWithCount(rule)),
        }),
        previewRule: (input) => {
            const { cursor } = input;
            const articles = data.articles
                .filter(matchesScope(input))
                .filter(
                    ({ feedId, id }) =>
                        !cursor ||
                        feedId > cursor.feedId ||
                        (feedId === cursor.feedId && id >= cursor.articleId),
                )
                .sort((a, b) => a.feedId - b.feedId || a.id - b.id);
            return previewRule(articles, input, searchableArticle);
        },
        createRule: (input) => {
            if ("preset" in input) {
                const existing = data.rules.find((rule) =>
                    isShortsRule(rule, null),
                );
                if (existing) {
                    return ruleWithCount(existing);
                }
                input = hideShortsRule(null);
            }
            assertRuleAction(input);
            const now = new Date().toISOString();
            const rule: Rule = {
                id: nextRuleId++,
                ...input,
                feedId: input.feedId ?? null,
                folderId: input.folderId ?? null,
                enabled: input.enabled ?? true,
                matchedCount: 0,
                createdAt: now,
                updatedAt: now,
            };
            data.rules.push(rule);
            applyReadRule(rule, data.articles);
            return ruleWithCount(rule);
        },
        updateRule: ({ id, input }) => {
            const rule = data.rules.find((candidate) => candidate.id === id);
            if (!rule) {
                throw new Error("The demo rule no longer exists.");
            }
            const next = {
                ...rule,
                ...input,
                updatedAt: new Date().toISOString(),
            };
            assertRuleAction(next);
            const reapply =
                rule.enabled !== next.enabled ||
                ruleDefinitionChanges(rule, next) !== null;
            Object.assign(rule, next);
            if (reapply) {
                applyReadRule(rule, data.articles);
            }
            return ruleWithCount(rule);
        },
        deleteRule: ({ id }) => {
            const index = data.rules.findIndex((rule) => rule.id === id);
            if (index < 0) {
                throw new Error("The demo rule no longer exists.");
            }
            data.rules.splice(index, 1);
        },
    } satisfies Partial<DemoHandlers>;

    return { visibility, applyNewFolderRules, handlers };
}
