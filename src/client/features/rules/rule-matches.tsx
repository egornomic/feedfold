import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { ApiInput } from "../../../shared/api/operations";
import { api } from "../../api/api";
import { rulePreviewKey } from "../../library/cache";

export function useRuleMatches(
    criteria: ApiInput<"previewRule">,
    complete: boolean,
) {
    const query = useInfiniteQuery({
        queryKey: [...rulePreviewKey, criteria],
        enabled: complete,
        initialPageParam: undefined as ApiInput<"previewRule">["cursor"],
        queryFn: async ({ signal, pageParam }) => {
            if (pageParam === undefined) {
                await new Promise((resolve) => window.setTimeout(resolve, 300));
                signal.throwIfAborted();
                return api.previewRule(criteria, signal);
            }
            return api.previewRule({ ...criteria, cursor: pageParam }, signal);
        },
        getNextPageParam: (page) => page.nextCursor,
        placeholderData: (previous) => (complete ? previous : undefined),
        gcTime: 0,
        retry: false,
    });
    const failed = complete && query.isError && !query.isFetchNextPageError;
    const checking =
        complete &&
        !failed &&
        (!query.data || query.isPlaceholderData || query.isRefetching);
    const pages = complete && !failed ? query.data?.pages : undefined;

    return {
        checking,
        first: pages?.[0],
        matches: pages?.flatMap((page) => page.matches) ?? [],
        retry: failed ? query.refetch : null,
        next:
            pages && !checking && query.hasNextPage
                ? {
                      load: query.fetchNextPage,
                      loading: query.isFetchingNextPage,
                      failed: query.isFetchNextPageError,
                  }
                : null,
    };
}

interface NextPage {
    loading: boolean;
    failed: boolean;
    load: () => void;
}

export function MoreMatches({ loading, failed, load }: NextPage) {
    const loadMore = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        const button = loadMore.current;
        if (!button || loading || failed) {
            return;
        }
        const observer = new IntersectionObserver(
            ([entry]) => {
                if (entry?.isIntersecting) {
                    load();
                }
            },
            {
                root: button.closest(".rule-preview-results"),
                rootMargin: "200px 0px",
            },
        );
        observer.observe(button);
        return () => observer.disconnect();
    }, [loading, failed, load]);

    return (
        <button
            ref={loadMore}
            className="quiet-button"
            type="button"
            onClick={() => load()}
            disabled={loading}
        >
            {loading ? "Loading…" : failed ? "Try again" : "Load more matches"}
        </button>
    );
}
