import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowRight, ArrowUpRight, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ApiInput } from "../../../shared/api/operations";
import type { matchContent } from "../../../shared/content-filter";
import { api } from "../../api/api";
import { routeUrl } from "../../app/route";
import { isDesktopApp } from "../../platform/desktop";
import { formatNumber } from "../../ui/number-format";

const COLLAPSED_MATCHES = 3;

type Example = NonNullable<ReturnType<typeof matchContent>>;

function ContentExample({ example }: { example: Example }) {
    const [filtered, setFiltered] = useState(false);
    const [position, setPosition] = useState(0);
    const { heading, image, before, line, after, section } =
        example.example(position);
    const context = (
        <>
            {heading && <strong>{heading}</strong>}
            {image && <img alt="" referrerPolicy="no-referrer" src={image} />}
        </>
    );
    const includeContext = example.sections > 0 || !section;
    return (
        <div className="content-example">
            <div className="content-example-heading">
                <strong>This article</strong>
                {example.count > 1 && (
                    <button
                        className="quiet-button"
                        type="button"
                        aria-label="Next match in this article"
                        onClick={() =>
                            setPosition((position + 1) % example.count)
                        }
                    >
                        {position + 1} of {example.count}{" "}
                        <ArrowRight size={14} aria-hidden="true" />
                    </button>
                )}
                <button
                    className="quiet-button"
                    type="button"
                    aria-pressed={filtered}
                    onClick={() => setFiltered(!filtered)}
                >
                    {filtered ? "Show matches" : "Preview result"}
                </button>
            </div>
            {before && (
                <p>{before.length > 140 ? `…${before.slice(-140)}` : before}</p>
            )}
            {!includeContext && context}
            {!filtered && (
                <mark>
                    {includeContext && context}
                    {line}
                </mark>
            )}
            {after && (
                <p>{after.length > 180 ? `${after.slice(0, 180)}…` : after}</p>
            )}
            {filtered && !before && !after && (
                <p>No other paragraphs in this article.</p>
            )}
        </div>
    );
}

export function RulePreview({
    criteria,
    complete,
    example,
    currentId,
}: {
    criteria: ApiInput<"previewRule">;
    complete: boolean;
    example: Example | null;
    currentId: number | undefined;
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
    const supportsTabs = !isDesktopApp();
    const first = data?.pages[0];
    const count = first?.matchedCount ?? 0;
    const condition = criteria.conditions[0];
    const content = condition?.field === "paragraph" ? condition : null;
    const canExpand = count > COLLAPSED_MATCHES + (example ? 1 : 0);
    const showAll = canExpand && expanded;
    const others =
        data?.pages
            .flatMap((page) => page.matches)
            .filter((match) => !example || match.id !== currentId) ?? [];
    const matches = showAll ? others : others.slice(0, COLLAPSED_MATCHES);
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

    const blocks = first?.blockCount ?? 0;
    const summary = content
        ? `${formatNumber(blocks)} ${content.target}${blocks === 1 ? "" : "s"} in ${formatNumber(count)} article${count === 1 ? "" : "s"}`
        : count === 1
          ? "1 match"
          : `${formatNumber(count)} matches`;
    return (
        <section
            className="rule-preview"
            aria-labelledby="rule-preview-heading"
            aria-busy={checking}
        >
            <div className="rule-preview-heading">
                <h3 id="rule-preview-heading">Preview</h3>
                <div aria-live="polite">
                    <span>{checking ? "Checking…" : count > 0 && summary}</span>
                    {!checking && canExpand && (
                        <button
                            type="button"
                            className="rule-preview-toggle"
                            aria-label={
                                expanded ? "Show less" : `Show all ${summary}`
                            }
                            aria-expanded={expanded}
                            aria-controls="rule-preview-results"
                            onClick={() => setExpanded(!expanded)}
                        >
                            {expanded ? "Show less" : "Show all"}
                            <ChevronDown size={16} aria-hidden="true" />
                        </button>
                    )}
                </div>
            </div>
            {!complete && (
                <p>
                    {content
                        ? "Enter a word or phrase to preview matching paragraphs."
                        : "Enter text for each condition to see matching articles."}
                </p>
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
            {(example || matches.length > 0) && (
                <div
                    id="rule-preview-results"
                    className="rule-preview-results"
                    key={JSON.stringify([criteria, showAll])}
                >
                    {example && <ContentExample example={example} />}
                    <ul aria-label="Matching articles">
                        {matches.map(({ id, title, feedTitle, excerpt }) => (
                            <li key={id}>
                                <a
                                    href={
                                        supportsTabs && !checking
                                            ? routeUrl({
                                                  kind: "article",
                                                  articleId: id,
                                              })
                                            : undefined
                                    }
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    <span className="rule-preview-entry">
                                        <span className="rule-preview-article">
                                            <span>{title}</span>
                                            <small>{feedTitle}</small>
                                        </span>
                                        {excerpt && (
                                            <span className="rule-preview-excerpt">
                                                {excerpt}
                                            </span>
                                        )}
                                    </span>
                                    {supportsTabs && !checking && (
                                        <span className="sr-only">
                                            {" "}
                                            (opens in a new tab)
                                        </span>
                                    )}
                                    {supportsTabs && (
                                        <ArrowUpRight
                                            size={16}
                                            aria-hidden="true"
                                        />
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
