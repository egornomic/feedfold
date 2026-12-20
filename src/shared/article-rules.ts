import { articleSearchColumns, articleTextMatcher } from "./article-search.js";
import type { Article, Rule, RuleCondition, RulePreview } from "./types.js";

export type RuleArticle = Record<
    (typeof articleSearchColumns)[number],
    string
> &
    Pick<Article, "media">;

export function previewRule<
    T extends Pick<Article, "id" | "title" | "feedTitle">,
>(articles: Iterable<T>, matches: (article: T) => boolean): RulePreview {
    const preview: RulePreview = {
        total: 0,
        matchedCount: 0,
        matches: [],
        nonMatches: [],
    };
    for (const article of articles) {
        preview.total++;
        const matched = matches(article);
        if (matched) {
            preview.matchedCount++;
        }
        const examples = matched ? preview.matches : preview.nonMatches;
        if (examples.length < 3) {
            const { id, title, feedTitle } = article;
            examples.push({ id, title, feedTitle });
        }
    }
    return preview;
}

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
