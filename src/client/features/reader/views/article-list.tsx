import { useQueryClient } from "@tanstack/react-query";
import {
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    Circle,
    Star,
} from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
    type ContextProp,
    type ItemProps,
    type ListProps,
    Virtuoso,
    type VirtuosoHandle,
} from "react-virtuoso";
import type { Article, Feed } from "../../../../shared/types";
import { articleQuery } from "../../../api/query";
import { usePreloadOnIntent } from "../../../ui/loading";
import { FeedFavicon } from "../../feeds/feed-favicon";
import { shouldShowArticleDescription } from "../article/article-content";
import {
    articleDate,
    articleLabel,
    mediaTypeLabel,
    sharedListHeading,
} from "../article/article-format";
import { articleImageUrl } from "../article/article-image-url";
import { ArticleThumbnailPlaceholder } from "../article/article-thumbnail-placeholder";
import { HiddenRules } from "../article/hidden-rules";
import { LinkifiedText } from "../article/linkified-text";
import { useMarkReadOnScroll } from "../interaction/reading-position";
import { counterMutationsForFeed } from "../reader-data";
import type { StoryGroup } from "../reader-state";

interface ListContext {
    count: number;
    hasMore: boolean;
    loadingMore: boolean;
    loadMoreError: boolean;
    loadMore: () => void;
    reviewGroup: (() => void) | undefined;
}

function ArticleRow({
    item,
    context,
    ...props
}: ItemProps<Article> & ContextProp<ListContext>) {
    return (
        <li
            {...props}
            data-article-id={item.id}
            className="virtual-article-row"
            aria-posinset={props["data-item-index"] + 1}
            aria-setsize={context.count}
        />
    );
}

function ArticleRows({
    context: _context,
    ...props
}: ListProps & ContextProp<ListContext>) {
    // biome-ignore lint/a11y/useSemanticElements: Virtuoso needs a div ref.
    return <div {...props} role="list" />;
}

function ArticleFooter({ context }: ContextProp<ListContext>) {
    return (
        <div
            className={`virtual-article-footer${context.hasMore ? "" : " is-end"}`}
            aria-live="polite"
        >
            {context.hasMore ? (
                <button
                    type="button"
                    className="secondary-button"
                    disabled={context.loadingMore}
                    onClick={context.loadMore}
                >
                    {context.loadingMore
                        ? "Loading more articles…"
                        : context.loadMoreError
                          ? "Try loading more articles again"
                          : "Load more articles"}
                </button>
            ) : context.reviewGroup ? (
                <button
                    type="button"
                    className="secondary-button"
                    onClick={context.reviewGroup}
                >
                    Show next unread group
                </button>
            ) : (
                <span>No more articles here</span>
            )}
        </div>
    );
}

function ArticleHeader() {
    return <div className="virtual-article-header" />;
}
const components = {
    Item: ArticleRow,
    List: ArticleRows,
    Header: ArticleHeader,
    Footer: ArticleFooter,
};
const articleKey = (_index: number, article: Article) => article.id;

function ArticleListThumbnail({
    imageUrl,
    first,
}: {
    imageUrl: string | null;
    first: boolean;
}) {
    const client = useQueryClient();
    const retryKey = ["thumbnail-retry", imageUrl];
    const [status, setStatus] = useState<"loading" | "loaded" | "failed">(() =>
        imageUrl && (client.getQueryData<number>(retryKey) ?? 0) > Date.now()
            ? "failed"
            : "loading",
    );

    if (imageUrl && status !== "failed") {
        return (
            <img
                className="article-card-image"
                src={articleImageUrl(imageUrl)}
                alt=""
                referrerPolicy="no-referrer"
                loading={first ? "eager" : "lazy"}
                fetchPriority={first ? "high" : "auto"}
                decoding="async"
                data-status={status}
                onLoad={() => setStatus("loaded")}
                onError={() => {
                    // Scrolling or reopening a list remounts its thumbnails.
                    client.setQueryData(retryKey, Date.now() + 30_000);
                    setStatus("failed");
                }}
            />
        );
    }

    return (
        <span
            className="article-card-image article-card-image-placeholder"
            aria-hidden="true"
        >
            <ArticleThumbnailPlaceholder />
        </span>
    );
}

function FeedHeading({
    article: { feedId, feedTitle },
    feeds,
    onOpenFeed,
}: {
    article: Article;
    feeds: Feed[];
    onOpenFeed: (id: number) => void;
}) {
    const feed = feeds.find((item) => item.id === feedId);
    const title = feed?.title ?? feedTitle;
    const label = (
        <>
            <FeedFavicon
                title={title}
                sourceUrl={feed?.siteUrl ?? feed?.feedUrl}
            />
            <span dir="auto">{title}</span>
        </>
    );
    return (
        <h2 className="group-heading">
            {feedId === null ? (
                label
            ) : (
                <button type="button" onClick={() => onOpenFeed(feedId)}>
                    {label}
                </button>
            )}
        </h2>
    );
}

function StoryDisclosure({
    story: { articles, expanded },
    titleId,
    onToggle,
    onMarkRead,
}: {
    story: StoryGroup;
    titleId: string;
    onToggle: () => void;
    onMarkRead: (articles: Article[]) => void;
}) {
    const count = articles.length - 1;
    const kind = articles.every((article) => article.media)
        ? "related video"
        : articles.every((article) => article.url?.includes("/commit/"))
          ? "more commit"
          : "related article";
    const sources = [
        ...new Set(articles.map((article) => article.feedTitle)),
    ].slice(1);
    const Chevron = expanded ? ChevronUp : ChevronDown;
    return (
        <span className="story-actions" dir="ltr">
            <button
                type="button"
                aria-expanded={expanded}
                aria-describedby={titleId}
                onClick={onToggle}
            >
                <Chevron aria-hidden="true" size={16} />
                <span>
                    <span className="sr-only">
                        {expanded ? "Hide" : "Show"}{" "}
                    </span>
                    {count} {kind}
                    {count === 1 ? "" : "s"}
                </span>
                {!expanded && sources.length > 0 && (
                    <span className="story-sources truncate">
                        {sources.slice(0, 2).join(", ")}
                        {sources.length > 2 ? "…" : ""}
                    </span>
                )}
            </button>
            {expanded && articles.some((article) => !article.isRead) && (
                <button
                    type="button"
                    aria-describedby={titleId}
                    onClick={() => onMarkRead(articles)}
                >
                    Mark group as read
                </button>
            )}
        </span>
    );
}

export function ArticleList({
    enabled,
    loadMoreError,
    articles,
    compactRuns,
    stories,
    collapsed,
    onToggleStory,
    onMarkStoryRead,
    singleFeed,
    feeds,
    focusArticleId,
    onFocusArticle,
    markReadOnScroll,
    showYouTubeDescriptions,
    hasMore,
    loadingMore,
    onLoadMore,
    onOpen,
    onOpenFeed,
    onMarkPassedRead,
    onToggleRead,
    onToggleSave,
}: {
    enabled: boolean;
    loadMoreError: boolean;
    articles: Article[];
    compactRuns: boolean;
    stories: ReadonlyMap<number, StoryGroup>;
    collapsed: Article | undefined;
    onToggleStory: (id: number) => void;
    onMarkStoryRead: (articles: Article[]) => void;
    singleFeed: boolean;
    feeds: Feed[];
    focusArticleId: number | undefined;
    onFocusArticle: () => void;
    markReadOnScroll: boolean;
    showYouTubeDescriptions: boolean;
    hasMore: boolean;
    loadingMore: boolean;
    onLoadMore: () => void;
    onOpen: (article: Article, keyboard: boolean) => void;
    onOpenFeed: ((id: number) => void) | undefined;
    onMarkPassedRead: (articles: Article[]) => Promise<unknown>;
    onToggleRead: (article: Article) => void;
    onToggleSave: (article: Article) => void;
}) {
    const client = useQueryClient();
    const onIntent = usePreloadOnIntent();
    const listRef = useRef<VirtuosoHandle>(null);
    const [reviewId, setReviewId] = useState<number>();
    // Wait for expansion. The first unread article can be several screens
    // below its group heading when the reader has already read part of it.
    useLayoutEffect(() => {
        if (reviewId !== undefined) {
            const index = articles.findIndex((row) => row.id === reviewId);
            listRef.current?.scrollToIndex({ index, align: "center" });
        }
    }, [articles, reviewId]);
    const focusRow = useCallback(
        (button: HTMLButtonElement | null) => {
            const list = button?.closest<HTMLElement>('[role="list"]');
            if (!button || !list) {
                return;
            }
            // Let Virtuoso measure the mounted rows and correct their offsets.
            // There is no need to wait for the scroll-end timer to reveal them.
            let frame = requestAnimationFrame(() => {
                frame = requestAnimationFrame(() => {
                    list.style.removeProperty("visibility");
                    button.focus({ preventScroll: true });
                    setReviewId(undefined);
                    onFocusArticle();
                });
            });
            return () => cancelAnimationFrame(frame);
        },
        [onFocusArticle],
    );

    const grouped = onOpenFeed !== undefined;
    const heading = grouped && singleFeed ? sharedListHeading(articles) : "";
    const scrollerRef = useMarkReadOnScroll(
        articles,
        enabled && !grouped && markReadOnScroll,
        onMarkPassedRead,
    );
    function loadMore() {
        if (enabled && hasMore && !loadingMore) {
            onLoadMore();
        }
    }

    function reviewGroup() {
        if (!collapsed?.storyId) {
            return;
        }
        onToggleStory(collapsed.storyId);
        setReviewId(collapsed.id);
    }

    function renderArticle(index: number, article: Article) {
        const label = articleLabel(article).slice(heading.length);
        const titleId = `list-title-${article.id}`;
        const { storyId } = article;
        const story = storyId && stories.get(storyId);
        const related = story && story.articles[0] !== article;
        const previous = articles[index - 1];
        // When other sources run out, keep each remaining headline in the
        // queue without repeating full magazine cards for the same feed.
        const compact =
            related ||
            (compactRuns &&
                !story &&
                article.title &&
                !article.media &&
                previous?.feedId === article.feedId &&
                articles[index - 2]?.feedId === article.feedId);
        const startsFeed =
            previous?.feedId !== article.feedId ||
            (article.feedId === null &&
                previous?.feedTitle !== article.feedTitle);
        const date = article.publishedAt ?? article.discoveredAt;
        return (
            <>
                {onOpenFeed && startsFeed && (
                    <FeedHeading
                        feeds={feeds}
                        article={article}
                        onOpenFeed={onOpenFeed}
                    />
                )}
                <div
                    className={
                        "article-list-item" +
                        `${compact ? " is-compact" : ""}` +
                        `${related ? " is-related" : ""}` +
                        `${article.isRead ? " is-read" : ""}`
                    }
                >
                    <button
                        className="article-open-button"
                        title={
                            grouped && singleFeed ? article.title : undefined
                        }
                        ref={
                            article.id === (reviewId ?? focusArticleId)
                                ? focusRow
                                : undefined
                        }
                        type="button"
                        aria-describedby={
                            article.hiddenByRuleIds
                                ? `article-${article.id}-rules`
                                : undefined
                        }
                        {...onIntent(() => {
                            if (
                                !client.isMutating(
                                    counterMutationsForFeed(article.feedId),
                                )
                            ) {
                                void client.prefetchQuery({
                                    ...articleQuery(article.id),
                                    retry: false,
                                });
                            }
                        })}
                        onClick={(event) => onOpen(article, event.detail === 0)}
                    >
                        <span className="sr-only">Open {label}</span>
                    </button>
                    <div className="article-card-content">
                        {!grouped && !compact && (
                            <ArticleListThumbnail
                                key={article.imageUrl}
                                imageUrl={article.imageUrl}
                                first={index === 0}
                            />
                        )}
                        <span className="article-list-copy" dir="auto">
                            <span
                                id={titleId}
                                className="article-list-title"
                                data-untitled={
                                    !article.title.trim() || undefined
                                }
                            >
                                {label}
                            </span>
                            <span className="article-list-meta">
                                {!grouped && (
                                    <>
                                        <span className="article-feed-identity">
                                            <span
                                                className="feed-name truncate"
                                                dir="auto"
                                            >
                                                {article.feedTitle}
                                            </span>
                                        </span>
                                        {article.media && (
                                            <span
                                                className={`article-media-badge ${article.media.type}`}
                                            >
                                                {mediaTypeLabel(article)}
                                            </span>
                                        )}
                                    </>
                                )}
                                <time
                                    dateTime={date}
                                    title={
                                        grouped
                                            ? new Date(date).toLocaleString()
                                            : undefined
                                    }
                                >
                                    <bdi>{articleDate(article)}</bdi>
                                </time>
                            </span>
                            {article.hiddenByRuleIds ? (
                                <HiddenRules
                                    ids={article.hiddenByRuleIds}
                                    listDescriptionId={`article-${article.id}-rules`}
                                />
                            ) : null}
                            {!grouped &&
                            !compact &&
                            article.title &&
                            article.summary &&
                            shouldShowArticleDescription(
                                article,
                                showYouTubeDescriptions,
                            ) ? (
                                <span
                                    className="article-list-summary-text"
                                    dir="auto"
                                >
                                    <LinkifiedText text={article.summary} />
                                </span>
                            ) : null}
                            {story && !related && story.articles.length > 1 && (
                                <StoryDisclosure
                                    story={story}
                                    titleId={titleId}
                                    onToggle={() => onToggleStory(storyId)}
                                    onMarkRead={onMarkStoryRead}
                                />
                            )}
                        </span>
                    </div>
                    <div className="article-card-state-actions">
                        <button
                            className="list-read-button"
                            type="button"
                            aria-label={
                                article.isRead
                                    ? `Mark ${label} as unread`
                                    : `Mark ${label} as read`
                            }
                            title={
                                article.isRead
                                    ? "Mark as unread"
                                    : "Mark as read"
                            }
                            onClick={() => onToggleRead(article)}
                        >
                            {article.isRead ? (
                                <CheckCircle2 aria-hidden="true" size={15} />
                            ) : (
                                <Circle aria-hidden="true" size={15} />
                            )}
                        </button>
                        <button
                            className={`list-save-button${article.isSaved ? " is-saved" : ""}`}
                            type="button"
                            aria-label={
                                article.isSaved
                                    ? `Remove ${label} from Saved`
                                    : `Save ${label}`
                            }
                            title={
                                article.isSaved ? "Remove from Saved" : "Save"
                            }
                            aria-pressed={article.isSaved}
                            onClick={() => onToggleSave(article)}
                        >
                            <Star
                                aria-hidden="true"
                                size={15}
                                fill={article.isSaved ? "currentColor" : "none"}
                            />
                        </button>
                    </div>
                </div>
            </>
        );
    }

    const focusIndex = articles.findIndex(
        (article) => article.id === focusArticleId,
    );
    // Keep the disclosure in reach when returning to the first related rows.
    const initialIndex = articles[focusIndex]?.storyId
        ? { index: focusIndex, align: "center" as const }
        : focusIndex;
    return (
        <Virtuoso
            ref={listRef}
            className="article-list"
            aria-label="Articles"
            data={articles}
            defaultItemHeight={125}
            itemContent={renderArticle}
            initialTopMostItemIndex={focusIndex < 0 ? undefined : initialIndex}
            computeItemKey={articleKey}
            components={components}
            context={{
                count: articles.length,
                hasMore,
                loadingMore,
                loadMoreError,
                loadMore,
                reviewGroup: collapsed ? reviewGroup : undefined,
            }}
            scrollerRef={scrollerRef}
            increaseViewportBy={{ top: 300, bottom: 400 }}
            endReached={() => {
                if (!loadMoreError) {
                    loadMore();
                }
            }}
        />
    );
}
