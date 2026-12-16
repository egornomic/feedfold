import { articleSearchColumns, articleTextMatcher } from "./article-search.js";
import type { Article, Rule, RuleCondition } from "./types.js";

export type RuleArticle = Record<
    (typeof articleSearchColumns)[number],
    string
> &
    Pick<Article, "media">;

export function ruleBehaviorChanged(rule: Rule, input: Partial<Rule>): boolean {
    const next = { ...rule, ...input };
    return (
        next.enabled !== rule.enabled ||
        next.action !== rule.action ||
        next.feedId !== rule.feedId ||
        next.folderId !== rule.folderId ||
        next.conditionOperator !== rule.conditionOperator ||
        next.conditions.length !== rule.conditions.length ||
        next.conditions.some(
            ({ field, pattern }, index) =>
                field !== rule.conditions[index]?.field ||
                pattern !== rule.conditions[index]?.pattern,
        )
    );
}

export function articleMatchesRule(
    article: RuleArticle,
    rule: Pick<Rule, "conditions" | "conditionOperator">,
): boolean {
    const matches = ({ field, pattern }: RuleCondition) => {
        const contains = articleTextMatcher(pattern);
        switch (field) {
            case "any":
                return articleSearchColumns.some((column) =>
                    contains(article[column]),
                );
            case "content":
                return (
                    contains(article.feed_text) ||
                    contains(article.content_text)
                );
            case "media":
                return contains(
                    article.media
                        ? `${article.media.provider} ${article.media.type}`
                        : "article",
                );
            default:
                return contains(article[field]);
        }
    };
    return rule.conditionOperator === "and"
        ? rule.conditions.every(matches)
        : rule.conditions.some(matches);
}
