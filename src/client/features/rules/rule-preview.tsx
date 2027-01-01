import { useInfiniteQuery } from "@tanstack/react-query";
import {
    ArrowUpRight,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Eye,
    List,
    SearchX,
    SlidersHorizontal,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ApiInput } from "../../../shared/api/operations";
import { normalizeSearchText } from "../../../shared/article-search";
import {
    type ContentMatcher,
    escapeSearchPattern,
} from "../../../shared/content-filter";
import type { RulePreview as Preview, RuleAction } from "../../../shared/rules";
import { api } from "../../api/api";
import { rulePreviewKey } from "../../library/cache";
import { routeUrl } from "../../platform/app-url";
import { isDesktopApp } from "../../platform/desktop";
import { formatNumber } from "../../ui/number-format";
import {
    ContentPreview,
    MatchText,
    type SelectedPassage,
} from "./content-preview";

import "./rule-preview.css";

const COLLAPSED_MATCHES = 3;

function showCurrentArticle(button: HTMLButtonElement | null) {
    button?.scrollIntoView({ block: "nearest" });
}

function useRuleMatches(criteria: ApiInput<"previewRule">, complete: boolean) {
    return useInfiniteQuery({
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
}

export function RulePreview({
    criteria,
    instruction,
    current,
    filter,
    action,
}: {
    criteria: ApiInput<"previewRule">;
    instruction: string | null;
    current: SelectedPassage | null;
    filter: ContentMatcher | null;
    action: RuleAction;
}) {
    const complete = instruction === null;
    const [reading, setReading] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const [previewId, setPreviewId] = useState<number>();
    const toggle = useRef<HTMLButtonElement>(null);
    const {
        data,
        isError,
        isPlaceholderData,
        isRefetching,
        refetch,
        fetchNextPage,
        hasNextPage,
        isFetchingNextPage,
        isFetchNextPageError,
    } = useRuleMatches(criteria, complete);
    const failed = complete && isError && !isFetchNextPageError;
    const checking =
        complete && !failed && (!data || isPlaceholderData || isRefetching);
    const pages = complete && !failed ? data?.pages : undefined;
    const first = pages?.[0];
    const count = first?.matchedCount ?? 0;
    const highlights = filter?.pattern ?? highlightPattern(criteria);
    const canExpand = count > (filter ? 1 : COLLAPSED_MATCHES);
    const showAll = canExpand && expanded;
    const all = pages?.flatMap((page) => page.matches) ?? [];
    const matches = showAll ? all : all.slice(0, COLLAPSED_MATCHES);
    const selected = all.find((match) => match.id === previewId);
    const previewArticleId = selected?.id ?? current?.article.id ?? all[0]?.id;
    const selection = current?.article.id === previewArticleId ? current : null;
    const showExample = filter && !showAll && previewArticleId !== undefined;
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
    const articles = `${formatNumber(count)} article${count === 1 ? "" : "s"}`;
    const passages =
        filter &&
        `${formatNumber(blocks)} ${filter.target}${blocks === 1 ? "" : "s"}`;
    const summary = filter
        ? `${passages} in ${articles}`
        : count === 1
          ? "1 match"
          : `${formatNumber(count)} matches`;
    const status = checking ? "Checking…" : count > 0 ? summary : "";
    const compactCount = filter ? `${passages} · ${articles}` : articles;
    function openExample(id: number) {
        setPreviewId(id);
        setExpanded(false);
        toggle.current?.focus({ preventScroll: true });
    }
    return (
        <>
            <button
                type="button"
                className="rule-preview-switch"
                aria-expanded={reading}
                aria-controls="rule-preview"
                onClick={() => setReading(!reading)}
            >
                {reading ? (
                    <SlidersHorizontal aria-hidden="true" size={16} />
                ) : (
                    <Eye aria-hidden="true" size={16} />
                )}
                {reading ? "Back to rule" : "Preview"}
                <span aria-live="polite">
                    {!reading &&
                        (checking
                            ? "Checking…"
                            : count
                              ? compactCount
                              : first && "No matches")}
                </span>
                <ChevronDown aria-hidden="true" size={16} />
            </button>
            <section
                id="rule-preview"
                className="rule-preview"
                aria-labelledby="rule-preview-heading"
                aria-busy={checking}
            >
                <div className="rule-preview-heading">
                    <div>
                        <h3 id="rule-preview-heading">Preview</h3>
                        <span aria-live="polite">{status}</span>
                    </div>
                    {!checking && canExpand && (
                        <button
                            ref={toggle}
                            type="button"
                            className="rule-preview-toggle"
                            aria-label={
                                showAll
                                    ? filter
                                        ? "Back to preview"
                                        : "Show less"
                                    : `Show all ${summary}`
                            }
                            aria-expanded={showAll}
                            aria-controls="rule-preview-results"
                            onClick={() => setExpanded(!showAll)}
                        >
                            {showAll ? (
                                <ChevronLeft size={15} aria-hidden="true" />
                            ) : (
                                <List size={15} aria-hidden="true" />
                            )}
                            {showAll
                                ? filter
                                    ? "Back"
                                    : "Show less"
                                : "Show all"}
                        </button>
                    )}
                </div>
                {(!complete || (!checking && first && !count)) && (
                    <EmptyPreview
                        instruction={instruction}
                        hasArticles={Boolean(first?.total)}
                        filter={filter}
                        action={action}
                    />
                )}
                {failed && (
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
                {showExample ? (
                    <div
                        id="rule-preview-results"
                        className="rule-preview-reading"
                        key={`${previewArticleId}:${criteria.conditions[0]?.pattern}`}
                    >
                        <ContentPreview
                            filter={filter}
                            articleId={previewArticleId}
                            selection={selection}
                            checking={checking}
                        />
                    </div>
                ) : (
                    matches.length > 0 && (
                        <div
                            id="rule-preview-results"
                            className="rule-preview-results"
                            key={JSON.stringify([criteria, showAll])}
                        >
                            <ul aria-label="Matching articles">
                                {matches.map((match) => (
                                    <li key={match.id}>
                                        <PreviewEntry
                                            match={match}
                                            highlights={highlights}
                                            checking={checking}
                                            current={
                                                match.id === previewArticleId
                                            }
                                            onPreview={
                                                filter ? openExample : null
                                            }
                                        />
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
                    )
                )}
                {!checking && first && !filter && count > 0 && (
                    <p className="rule-impact">
                        {action === "keep"
                            ? "Keep only"
                            : action === "hide"
                              ? "Hide"
                              : "Mark as read"}
                        <strong>
                            {formatNumber(count)} of{" "}
                            {formatNumber(first.total ?? count)} articles
                        </strong>
                    </p>
                )}
            </section>
        </>
    );
}

function highlightPattern(criteria: ApiInput<"previewRule">) {
    const terms = criteria.conditions
        .filter(({ field }) => field === "title" || field === "any")
        .map(({ pattern }) => escapeSearchPattern(normalizeSearchText(pattern)))
        .filter(Boolean);
    return terms.length ? new RegExp(terms.join("|"), "iu") : null;
}

function PreviewEntry({
    match: { id, title, feedTitle, excerpt },
    highlights,
    checking,
    current,
    onPreview,
}: {
    match: Preview["matches"][number];
    highlights: RegExp | null;
    checking: boolean;
    current: boolean;
    onPreview: ((id: number) => void) | null;
}) {
    const entry = (
        <span className="rule-preview-entry">
            <span className="rule-preview-article">
                <span dir="auto">
                    {!onPreview && highlights ? (
                        <MatchText text={title} pattern={highlights} />
                    ) : (
                        title
                    )}
                </span>
                <small dir="auto">{feedTitle}</small>
            </span>
            {excerpt && highlights && (
                <span className="rule-preview-excerpt" dir="auto">
                    <MatchText text={excerpt} pattern={highlights} />
                </span>
            )}
        </span>
    );
    if (onPreview) {
        return (
            <button
                type="button"
                className="rule-preview-row"
                ref={current ? showCurrentArticle : undefined}
                aria-label={`Preview ${title}`}
                aria-current={current || undefined}
                onClick={() => onPreview(id)}
                disabled={checking}
            >
                {entry}
                <ChevronRight size={16} aria-hidden="true" />
            </button>
        );
    }
    const link = !isDesktopApp && !checking;
    return (
        <a
            className="rule-preview-row"
            href={
                link ? routeUrl({ kind: "article", articleId: id }) : undefined
            }
            target="_blank"
            rel="noopener noreferrer"
        >
            {entry}
            {link && (
                <>
                    <span className="sr-only"> (opens in a new tab)</span>
                    <ArrowUpRight size={16} aria-hidden="true" />
                </>
            )}
        </a>
    );
}

function EmptyPreview({
    instruction,
    hasArticles,
    filter,
    action,
}: {
    instruction: string | null;
    hasArticles: boolean;
    filter: ContentMatcher | null;
    action: RuleAction;
}) {
    let title = hasArticles
        ? "No matching articles."
        : "No articles in this selection.";
    let text = "You can still save this rule for new articles.";
    if (instruction) {
        title = "See what changes";
        text = instruction;
    } else if (hasArticles && filter?.target === "section") {
        text =
            "A section needs a heading or image. Choose Paragraph to include standalone text.";
    } else if (hasArticles && action === "keep") {
        text =
            "Only articles matched by another keep rule will appear in this scope.";
    }
    return (
        <div className="preview-empty" role="status">
            {instruction === null ? (
                <SearchX size={23} aria-hidden="true" />
            ) : (
                <FoldedPage />
            )}
            <strong>{title}</strong>
            <p>{text}</p>
        </div>
    );
}

function FoldedPage() {
    return (
        <svg
            aria-hidden="true"
            width="104"
            height="88"
            viewBox="0 0 104 88"
            fill="none"
        >
            <g stroke="var(--muted)" strokeOpacity=".36" fill="var(--surface)">
                <rect
                    x="26"
                    y="12"
                    width="58"
                    height="66"
                    rx="6"
                    transform="rotate(10 55 45)"
                    opacity=".55"
                />
                <rect x="21" y="8" width="60" height="72" rx="6" />
            </g>
            <path
                d="M31 19h23m-23 7h39m-39 37h39m-39 6h25"
                stroke="var(--muted)"
                strokeLinecap="round"
                strokeWidth="3"
                opacity=".48"
            />
            <g fill="currentColor">
                <path d="M21 33h60l-9 8H12z" />
                <path d="M12 41h60l9 8H21z" opacity=".5" />
                <path d="M21 49h60l-9 8H12z" opacity=".8" />
            </g>
            <path
                d="M26 37h38m-38 8h30m-30 8h21"
                stroke="var(--bg)"
                strokeWidth="2"
                strokeLinecap="round"
                opacity=".72"
            />
        </svg>
    );
}
