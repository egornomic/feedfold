import { articleSearchColumns, articleTextMatcher } from "./article-search.js";
import type { Article, Rule, RuleCondition } from "./types.js";

export type RuleArticle = Record<
    (typeof articleSearchColumns)[number],
    string
> &
    Pick<Article, "media">;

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
