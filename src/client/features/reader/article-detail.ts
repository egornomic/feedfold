import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { ApiError } from "../../../shared/api/error.js";
import type { Article } from "../../../shared/types";
import { articleStates, readerKeys } from "../../library/cache";
import { articleQuery } from "../../library/queries";
import { errorMessage } from "../../ui/error-message.js";

// A detail request has no feed filter. Keep the menu and rule explanation
// for the subscription the reader opened while that link still exists.
function detailInQueue(detail: Article, listed: Article): Article {
    if (
        detail.feedId === listed.feedId ||
        !detail.memberships?.some(({ feedId }) => feedId === listed.feedId)
    ) {
        return detail;
    }
    const { feedId, feedTitle, folderId, memberships, hiddenByRuleIds } =
        listed;
    return {
        ...detail,
        feedId,
        feedTitle,
        folderId,
        memberships,
        hiddenByRuleIds,
    };
}

function articleMissing(error: Error | null) {
    return error instanceof ApiError && error.status === 404;
}

export function useArticleDetail(
    articleId: number | null,
    listed: Article | undefined,
    changingCounters: boolean,
) {
    const client = useQueryClient();
    const flags = articleStates(client);
    const detail = useQuery({
        ...articleQuery(articleId ?? 0),
        enabled: articleId !== null && !changingCounters,
        // The startup request may already have confirmed a stale link.
        retryOnMount: ({ state }) => !articleMissing(state.error),
        refetchInterval: ({ state }) => {
            const status = state.data?.extractionStatus;
            return status === "pending" || status === "processing"
                ? 2_000
                : false;
        },
    });
    const outdated = !!(
        listed &&
        detail.data &&
        listed.contentRevision > detail.data.contentRevision
    );
    const body = outdated ? undefined : detail.data;
    const activeArticle = useMemo(() => {
        if (!listed) {
            return null;
        }
        return flags.current(body ? detailInQueue(body, listed) : listed);
    }, [body, flags, listed]);

    // A publisher can correct the story between the list and body requests.
    useEffect(() => {
        if (outdated && !detail.isFetching && !detail.isError) {
            void client.invalidateQueries(
                { queryKey: readerKeys.article(listed.id) },
                { cancelRefetch: false },
            );
        }
    }, [client, outdated, listed?.id, detail.isFetching, detail.isError]);

    return {
        body,
        activeArticle,
        pending: !listed && detail.isPending,
        missing: articleMissing(detail.error),
        error: !body && detail.error ? errorMessage(detail.error) : null,
        retry: () => {
            void detail.refetch();
        },
    };
}
