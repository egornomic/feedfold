import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { toast } from "sonner";
import {
    MARK_READ_BATCH_SIZE,
    type MarkReadAgeDays,
} from "../../../shared/reading-options";
import type { Article } from "../../../shared/types";
import { api } from "../../api/api";
import {
    type ArticleEdit,
    type ArticleStateChange,
    editValues,
    pendingArticleEdits,
} from "../../library/article-edits";
import { useEditArticles } from "../../library/article-state";
import { articleStates, readerKeys } from "../../library/cache";
import { articleQuery } from "../../library/queries";
import { copyText } from "../../platform/clipboard";
import { useReaderPreferences } from "../../session/provider";
import { errorMessage } from "../../ui/error-message.js";
import type { AppRouteController } from "../navigation/route";
import { useArticleNavigation } from "./article-navigation";
import type { ArticleQueueController } from "./article-queue";
import { articleFiltersForReaderRoute } from "./reader-state";

interface ArticleActionsOptions {
    queue: ArticleQueueController;
    route: AppRouteController;
}

function articleUpdateFailure(change: ArticleStateChange) {
    if (change.isSaved !== undefined) {
        return change.isSaved
            ? "Could not save the article"
            : "Could not remove the article from Saved";
    }
    return change.isRead
        ? "Could not mark the article as read"
        : "Could not mark the article as unread";
}

function articleQuantity(count: number) {
    return `${count} ${count === 1 ? "article" : "articles"}`;
}

function markedReadMessage(count: number, showCounts: boolean) {
    return showCounts
        ? `Marked ${articleQuantity(count)} as read`
        : "Articles marked as read";
}

async function copyArticleUrl(article: Article | null) {
    if (!article?.url) {
        toast("This article has no source link.");
        return;
    }
    try {
        await copyText(article.url);
        toast("Article link copied");
    } catch {
        toast(
            "Could not copy the article link. Copy it from the source page instead.",
        );
    }
}

function openArticleSource(article: Article | null) {
    if (!article?.url) {
        toast("This article has no source link.");
        return;
    }
    window.open(article.url, "_blank", "noopener,noreferrer");
}

export function useArticleActions({ queue, route }: ArticleActionsOptions) {
    const showCounts = useReaderPreferences((state) => state.showUnreadCounts);
    const client = useQueryClient();
    const loadArticles = queue.loadArticles;
    const editArticles = useEditArticles();
    const save = useCallback(
        async (edit: ArticleEdit, failureMessage?: string) => {
            try {
                await editArticles(edit);
                return true;
            } catch (caught) {
                const message =
                    failureMessage ??
                    articleUpdateFailure(editValues(edit).change);
                toast(`${message}. ${errorMessage(caught)}`);
                return false;
            }
        },
        [editArticles],
    );

    // Both scrolling and the toolbar select unread rows from the same queue.
    // Keep that selection fixed and let each batch roll back independently.
    const markArticlesRead = useCallback(
        async (
            articles: Article[],
            failureMessage = "Could not mark articles as read",
        ) => {
            for (let i = 0; i < articles.length; i += MARK_READ_BATCH_SIZE) {
                const marked = await save(
                    { markRead: articles.slice(i, i + MARK_READ_BATCH_SIZE) },
                    failureMessage,
                );
                if (!marked) {
                    return false;
                }
            }
            return true;
        },
        [save],
    );

    const markOpenedArticleRead = useCallback(
        (article: Article) => {
            const pending = pendingArticleEdits(client);
            if (pending.get(article.id)?.isRead !== undefined) {
                return;
            }
            // The state response includes the complete article. For articles
            // already prepared, only ask the server for a count.
            const detail = client.getQueryState(readerKeys.article(article.id));
            if (
                detail?.data !== undefined ||
                detail?.fetchStatus === "fetching" ||
                pending.size > 0
            ) {
                void save({ markRead: [article], opened: true });
                // A queued write must not hold up the next story.
                if (pending.size && !detail?.data) {
                    void client.prefetchQuery(articleQuery(article.id));
                }
            } else {
                void save({ article, change: { isRead: true } });
            }
        },
        [save, client],
    );

    // A second shortcut can arrive before an earlier change reaches the
    // cache or before React renders the updated article.
    function toggleState(
        article: Article,
        field: keyof ArticleStateChange,
        notify: boolean,
    ) {
        const pending = pendingArticleEdits(client).get(article.id);
        const next = !(
            pending?.[field] ?? articleStates(client).current(article)[field]
        );
        void save({ article, change: { [field]: next } }).then((saved) => {
            if (saved && notify) {
                if (field === "isRead") {
                    toast(
                        next
                            ? "Article marked as read"
                            : "Article marked as unread",
                    );
                } else {
                    toast(next ? "Article saved" : "Removed from Saved");
                }
            }
        });
    }

    const navigation = useArticleNavigation({
        queue,
        route,
        markOpenedArticleRead,
        markArticlesRead,
    });

    const markVisibleRead = useCallback(
        async (articles = queue.articles) => {
            const unreadArticles = articles.filter(
                (article) => !article.isRead,
            );
            if (unreadArticles.length === 0) {
                toast("This view has no unread articles.");
                return;
            }
            if (await markArticlesRead(unreadArticles)) {
                toast(markedReadMessage(unreadArticles.length, showCounts));
            }
        },
        [markArticlesRead, queue.articles, showCounts],
    );

    const markOlder = useMutation({
        async mutationFn(days: MarkReadAgeDays) {
            const filters = articleFiltersForReaderRoute(route.readerRoute);
            const noMatchesMessage = "No matching unread articles";
            const { count, olderThan } = await api.previewMarkRead({
                ...filters,
                olderThanDays: days,
            });
            // "This view" must still refer to the list the reader chose.
            if (route.current() !== route.route) {
                return;
            }
            if (count === 0) {
                toast(noMatchesMessage);
                return;
            }
            if (
                !window.confirm(
                    showCounts
                        ? `Mark ${articleQuantity(count)} as read?`
                        : `Mark all articles older than ${days === 1 ? "a day" : `${days} days`} in this view as read?`,
                )
            ) {
                return;
            }
            const { updated } = await api.markRead({
                ...filters,
                olderThan,
                confirmedCount: count,
            });
            await Promise.all([
                client.invalidateQueries({
                    queryKey: readerKeys.bootstrap,
                }),
                loadArticles(),
            ]);
            toast(
                updated === 0
                    ? noMatchesMessage
                    : markedReadMessage(updated, showCounts),
            );
        },
        onError(caught) {
            toast(
                `Could not mark older articles as read: ${errorMessage(caught)}`,
            );
        },
    });

    return {
        ...navigation,
        markReadPending: markOlder.isPending,
        markOlderArticlesRead: markOlder.mutate,
        toggleRead: (article: Article, notify = false) =>
            toggleState(article, "isRead", notify),
        toggleSave: (article: Article, notify = false) =>
            toggleState(article, "isSaved", notify),
        copyArticleUrl,
        openArticleSource,
        markPassedArticlesRead: markArticlesRead,
        markVisibleRead,
    };
}

export type ArticleActions = ReturnType<typeof useArticleActions>;
