import type { MutationFilters, QueryClient } from "@tanstack/react-query";
import type { Article } from "../../shared/types.js";

export const counterMutationKey = ["article-state"];

export type ArticleStateChange = Partial<Pick<Article, "isRead" | "isSaved">>;

export type ArticleUpdate = { id: number } & ArticleStateChange;

export type ArticleEdit =
    | { article: Article; change: ArticleStateChange }
    | { markRead: readonly Article[]; opened?: true };

export function editValues(edit: ArticleEdit) {
    return "article" in edit
        ? { articles: [edit.article], change: edit.change }
        : { articles: edit.markRead, change: { isRead: true } };
}

// Several shortcuts can be waiting for the same article. The last choice
// for each field is the one the next shortcut or download must respect.
export function pendingArticleEdits(client: QueryClient) {
    const edits = new Map<number, ArticleStateChange>();
    const pending = client.getMutationCache().findAll({
        mutationKey: counterMutationKey,
        status: "pending",
    });
    for (const { state } of pending) {
        const { articles, change } = editValues(state.variables as ArticleEdit);
        for (const { id } of articles) {
            edits.set(id, { ...edits.get(id), ...change });
        }
    }
    return edits;
}

export function belongsToFeed(
    article: Pick<Article, "feedId" | "memberships">,
    feedId: number,
) {
    return (
        article.feedId === feedId ||
        article.memberships?.some((link) => link.feedId === feedId)
    );
}

// An individual feed can load while another feed is updating. Combined
// views may include the changed articles and must wait for their new state.
export function counterMutationsForFeed(
    feedId?: number | null,
): MutationFilters {
    return {
        mutationKey: counterMutationKey,
        predicate: ({ state }) =>
            feedId == null ||
            editValues(state.variables as ArticleEdit).articles.some(
                (article) => belongsToFeed(article, feedId),
            ),
    };
}
