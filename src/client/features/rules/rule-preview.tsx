import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ApiInput } from "../../../shared/api/operations";
import { api } from "../../api/api";
import { routeUrl } from "../../app/route";
import { isDesktopApp } from "../../platform/desktop";
import { formatNumber } from "../../ui/number-format";

const COLLAPSED_MATCHES = 3;

export function RulePreview({
    criteria,
    complete,
}: {
    criteria: ApiInput<"previewRule">;
    complete: boolean;
}) {
    const [expanded, setExpanded] = useState(false);
    const {
        data,
        isError,
        isPlaceholderData,
        refetch,
        fetchNextPage,
        hasNextPage,
        isFetchingNextPage,
        isFetchNextPageError,
    } = useInfiniteQuery({
        queryKey: ["rule-preview", criteria],
        enabled: complete,
        initialPageParam: undefined as ApiInput<"previewRule">["cursor"],
        queryFn: async ({ signal, pageParam }) => {
            if (pageParam !== undefined) {
                return api.previewRule(
                    { ...criteria, cursor: pageParam },
                    signal,
                );
            }
            await new Promise((resolve) => window.setTimeout(resolve, 300));
            signal.throwIfAborted();
            return api.previewRule(criteria, signal);
        },
        getNextPageParam: (page) => page.nextCursor,
        placeholderData: (previous) => (complete ? previous : undefined),
        gcTime: 0,
        retry: false,
    });
    const checking = complete && !isError && (!data || isPlaceholderData);
    const canOpenTab = !checking && !isDesktopApp();
    const first = data?.pages[0];
    const count = first?.matchedCount ?? 0;
    const canExpand = count > COLLAPSED_MATCHES;
    const showAll = canExpand && expanded;
    const matches =
        (showAll
            ? data?.pages.flatMap((page) => page.matches)
            : first?.matches.slice(0, COLLAPSED_MATCHES)) ?? [];
    const canLoadMore = showAll && hasNextPage && !checking;
    const loadMore = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        const button = loadMore.current;
        if (
            !button ||
            !canLoadMore ||
            isFetchingNextPage ||
            isFetchNextPageError
        ) {
            return;
        }
        const observer = new IntersectionObserver(
            ([entry]) => {
                if (entry?.isIntersecting) {
                    void fetchNextPage();
                }
            },
            {
                root: button.closest(".rule-preview-results"),
                rootMargin: "200px 0px",
            },
        );
        observer.observe(button);
        return () => observer.disconnect();
    }, [canLoadMore, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

    const summary = count === 1 ? "1 match" : `${formatNumber(count)} matches`;
    return (
        <section
            className="rule-preview"
            aria-labelledby="rule-preview-heading"
            aria-busy={checking}
        >
            <div className="rule-preview-heading">
                <h3 id="rule-preview-heading">
                    Preview{showAll && !checking && <span>{summary}</span>}
                </h3>
                <div aria-live="polite">
                    {checking ? (
                        "Checking…"
                    ) : canExpand ? (
                        <button
                            type="button"
                            className="rule-preview-toggle"
                            aria-expanded={expanded}
                            aria-controls="rule-preview-results"
                            onClick={() => setExpanded(!expanded)}
                        >
                            {expanded ? "Show less" : `Show all ${summary}`}
                            <ChevronDown size={16} aria-hidden="true" />
                        </button>
                    ) : (
                        count > 0 && summary
                    )}
                </div>
            </div>
            {!complete && (
                <p>Enter text for each condition to see matching articles.</p>
            )}
            {isError && !data && (
                <div className="rule-preview-error">
                    <p>Preview unavailable.</p>
                    <button
                        className="quiet-button"
                        type="button"
                        onClick={() => void refetch()}
                    >
                        Try again
                    </button>
                </div>
            )}
            {!checking && first && !count && (
                <p role="status">
                    {first.total
                        ? "No matching articles."
                        : "No articles in this selection."}
                </p>
            )}
            {matches.length > 0 && (
                <div
                    id="rule-preview-results"
                    className="rule-preview-results"
                    key={JSON.stringify([criteria, showAll])}
                >
                    <ul aria-label="Matching articles">
                        {matches.map(({ id, title, feedTitle }) => (
                            <li key={id}>
                                <a
                                    href={
                                        canOpenTab
                                            ? routeUrl({
                                                  kind: "article",
                                                  articleId: id,
                                              })
                                            : undefined
                                    }
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    <span className="rule-preview-article">
                                        <span>{title}</span>
                                        <small>{feedTitle}</small>
                                    </span>
                                    {canOpenTab && (
                                        <>
                                            <span className="sr-only">
                                                {" "}
                                                (opens in a new tab)
                                            </span>
                                            <ArrowUpRight
                                                size={16}
                                                aria-hidden="true"
                                            />
                                        </>
                                    )}
                                </a>
                            </li>
                        ))}
                    </ul>
                    {canLoadMore && (
                        <button
                            ref={loadMore}
                            className="quiet-button"
                            type="button"
                            onClick={() => void fetchNextPage()}
                            disabled={isFetchingNextPage}
                        >
                            {isFetchingNextPage
                                ? "Loading…"
                                : isFetchNextPageError
                                  ? "Try again"
                                  : "Load more matches"}
                        </button>
                    )}
                </div>
            )}
        </section>
    );
}
