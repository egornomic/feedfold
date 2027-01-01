import {
    articleSearchColumns,
    articleTextMatcher,
    normalizeSearchText,
} from "./article-search.js";
import { contentMatcher, matchArticleContent } from "./content-filter.js";
import type { Article, Rule, RuleCondition, RulePreview } from "./types.js";

export type RuleArticle = Record<
    (typeof articleSearchColumns)[number],
    string
> &
    Pick<Article, "media"> & {
        loadContent: () => Pick<Article, "feedContentHtml" | "contentHtml">;
    };

type Criteria = Pick<Rule, "conditions" | "conditionOperator">;

const PREVIEW_PAGE_SIZE = 50;

export function previewRule<
    T extends Pick<Article, "id" | "title" | "feedTitle"> & { feedId: number },
>(
    articles: Iterable<T>,
    input: Criteria & { cursor?: RulePreview["nextCursor"] },
    toArticle: (row: T) => RuleArticle,
): RulePreview {
    const matchesRule = ruleMatcher(input);
    const countMatches = !input.cursor;
    const page: RulePreview = { matches: [] };
    let total = 0;
    let matchedCount = 0;
    for (const article of articles) {
        total++;
        const match = matchesRule(toArticle(article));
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

type RuleDefinition = Criteria & Pick<Rule, "action" | "feedId" | "folderId">;

// Names and the enabled switch don't change what matches. A scope is one
// choice, so a change always replaces both IDs together.
export function ruleDefinitionChanges(rule: Rule, next: RuleDefinition) {
    const changes: Partial<RuleDefinition> = {};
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

export function ruleMatcher(rule: Criteria) {
    const first = rule.conditions[0];
    if (first?.field === "paragraph") {
        const filter = contentMatcher(first);
        return (article: RuleArticle) => {
            // Only fetch and parse HTML for candidates with the phrase in readable text.
            if (
                !filter.pattern.test(article.feed_text) &&
                !filter.pattern.test(article.content_text) &&
                !filter.pattern.test(normalizeSearchText(article.summary))
            ) {
                return false;
            }
            return matchArticleContent(
                { ...article.loadContent(), summary: article.summary },
                filter,
            );
        };
    }
    const tests = rule.conditions.map(articleCondition);
    return (article: RuleArticle) =>
        rule.conditionOperator === "and"
            ? tests.every((matches) => matches(article))
            : tests.some((matches) => matches(article));
}

function articleCondition({ field, pattern }: RuleCondition) {
    const contains = articleTextMatcher(pattern);
    return (article: RuleArticle) => {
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
}
