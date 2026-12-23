import {
    articleSearchColumns,
    articleTextMatcher,
    normalizeSearchText,
} from "./article-search.js";
import { contentMatcher, matchContent } from "./content-filter.js";
import type { Article, Rule, RuleCondition, RulePreview } from "./types.js";

export type RuleArticle = Record<
    (typeof articleSearchColumns)[number],
    string
> &
    Pick<Article, "media"> & {
        loadContent: () => Pick<Article, "feedContentHtml" | "contentHtml">;
    };

const PREVIEW_PAGE_SIZE = 50;

export function previewRule<
    T extends Pick<Article, "id" | "title" | "feedTitle"> & { feedId: number },
>(
    articles: Iterable<T>,
    matchesRule: (article: T) => ReturnType<typeof matchRule>,
    countMatches: boolean,
): RulePreview {
    const page: RulePreview = { matches: [] };
    let total = 0;
    let matchedCount = 0;
    for (const article of articles) {
        total++;
        const match = matchesRule(article);
        if (!match) {
            continue;
        }
        if (match !== true && countMatches) {
            page.blockCount = (page.blockCount ?? 0) + match.count;
        }
        matchedCount++;
        if (matchedCount <= PREVIEW_PAGE_SIZE) {
            const { id, title, feedTitle } = article;
            page.matches.push({
                id,
                title,
                feedTitle,
                ...(match !== true && { excerpt: match.excerpt }),
            });
        } else if (!page.nextCursor) {
            // Resume at the first unreturned match, even for sparse rules.
            page.nextCursor = { feedId: article.feedId, articleId: article.id };
            if (!countMatches) {
                break;
            }
        }
    }
    return countMatches ? { ...page, total, matchedCount } : page;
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

export function ruleBehaviorChanged(rule: Rule, input: Partial<Rule>): boolean {
    const next = { ...rule, ...input };
    return (
        next.enabled !== rule.enabled ||
        next.action !== rule.action ||
        next.feedId !== rule.feedId ||
        next.folderId !== rule.folderId ||
        next.conditionOperator !== rule.conditionOperator ||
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
    );
}

export function matchRule(
    article: RuleArticle,
    rule: Pick<Rule, "conditions" | "conditionOperator">,
) {
    const first = rule.conditions[0];
    if (first?.field === "paragraph") {
        const filter = contentMatcher(first);
        // Only fetch and parse HTML for candidates with the phrase in readable text.
        if (
            !filter.pattern.test(article.feed_text) &&
            !filter.pattern.test(article.content_text) &&
            !filter.pattern.test(normalizeSearchText(article.summary))
        ) {
            return false;
        }
        const { feedContentHtml, contentHtml } = article.loadContent();
        const feed = matchContent(feedContentHtml, article.summary, [filter]);
        const full =
            contentHtml && contentHtml !== feedContentHtml
                ? matchContent(contentHtml, "", [filter])
                : null;
        // Count each article once, even if the same paragraphs are present in both versions.
        return full && full.count > (feed?.count ?? 0) ? full : feed;
    }
    const matches = ({ field, pattern }: RuleCondition) => {
        const contains = articleTextMatcher(pattern);
        switch (field) {
            case "paragraph":
                return false;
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
