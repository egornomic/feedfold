import { useQueryClient } from "@tanstack/react-query";
import {
    CheckCheck,
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    Circle,
    Layers,
    Star,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import {
    type ContextProp,
    type ItemProps,
    type ListProps,
    Virtuoso,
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
    type StoryGroup,
    sharedListHeading,
    storyLabel,
} from "../article/article-format";
import { StoryMarker } from "../article/article-group";
import { articleImageUrl } from "../article/article-image-url";
import { ArticleThumbnailPlaceholder } from "../article/article-thumbnail-placeholder";
import { HiddenRules } from "../article/hidden-rules";
import { LinkifiedText } from "../article/linkified-text";
import { useMarkReadOnScroll } from "../interaction/reading-position";
import { counterMutationsForFeed } from "../reader-data";

interface ListContext {
    count: number;
    hasMore: boolean;
    loadingMore: boolean;
    loadMoreError: boolean;
    loadMore: () => void;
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

function StoryHeading({
    story,
    showSource,
    onMarkRead,
}: {
    story: StoryGroup;
    showSource: boolean;
    onMarkRead: (articles: Article[]) => void;
}) {
    const read = story.articles.every((article) => article.isRead);
    const action = read ? "All read" : "Mark group as read";
    const Heading = showSource ? "h2" : "h3";
    return (
        <div className="story-heading story-bar">
            <Heading>
                <Layers aria-hidden="true" size={16} />
                <span className="article-list-meta">
                    {showSource && story.source && <bdi>{story.source}</bdi>}
                    <span>{storyLabel(story)}</span>
                </span>
            </Heading>
            <button
                type="button"
                aria-label={action}
                title={action}
                aria-describedby={`story-title-${story.articles[0]?.id}`}
                disabled={read}
                onClick={() => onMarkRead(story.articles)}
            >
                <CheckCheck aria-hidden="true" size={16} />
                <span>{action}</span>
            </button>
        </div>
    );
}

function RelatedHeadlines({
    story,
    expanded,
    onToggle,
}: {
    story: StoryGroup;
    expanded: boolean;
    onToggle: () => void;
}) {
    const count = story.articles.length - 1;
    const Icon = expanded ? ChevronUp : ChevronDown;
    return (
        <button
            type="button"
            className="related-headlines"
            aria-expanded={expanded}
            aria-describedby={`story-title-${story.articles[0]?.id}`}
            aria-label={`${expanded ? "Hide" : "Show"} ${count} related ${story.kind}${count === 1 ? "" : "s"}`}
            onClick={onToggle}
        >
            +{count} related
            <Icon aria-hidden="true" size={14} />
        </button>
    );
}

const storyTime = {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
} as const;
const storyDate = new Intl.DateTimeFormat(undefined, storyTime);
const postDate = new Intl.DateTimeFormat(undefined, {
    ...storyTime,
    second: "2-digit",
});

export function ArticleList({
    enabled,
    loadMoreError,
    articles: queue,
    stories,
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
    stories: ReadonlyMap<number, StoryGroup>;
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
                    onFocusArticle();
                });
            });
            return () => cancelAnimationFrame(frame);
        },
        [onFocusArticle],
    );

    const grouped = onOpenFeed !== undefined;
    const preview = grouped && !singleFeed;
    const [expanded, setExpanded] = useState(() => new Set<number>());
    function toggleStory(id: number) {
        setExpanded((current) => {
            const next = new Set(current);
            if (!next.delete(id)) {
                next.add(id);
            }
            return next;
        });
    }
    // Keep every article in the reader queue. Only the overview folds rows.
    const articles = useMemo(() => {
        if (!preview) {
            return queue;
        }
        return queue.filter(
            (article, index) =>
                !article.storyId ||
                article.storyId !== queue[index - 1]?.storyId ||
                expanded.has(article.storyId),
        );
    }, [queue, preview, expanded]);
    const focusLead = focusArticleId
        ? stories.get(focusArticleId)?.articles[0]
        : undefined;
    const focusId =
        preview && focusLead?.storyId && !expanded.has(focusLead.storyId)
            ? focusLead.id
            : focusArticleId;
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

    function renderArticle(index: number, article: Article) {
        const label = articleLabel(article).slice(heading.length);
        const story = stories.get(article.id);
        const startsStory = story?.articles[0] === article;
        const disclosure = preview && startsStory && article.storyId;
        const related = story && !disclosure;
        const sameSource = !grouped && story?.source;
        const previous = articles[index - 1];
        const startsFeed =
            previous?.feedId !== article.feedId ||
            (article.feedId === null &&
                previous?.feedTitle !== article.feedTitle);
        const date = article.publishedAt ?? article.discoveredAt;
        const dateFormat = story?.kind === "post" ? postDate : storyDate;
        const actions = (
            <span className="article-card-state-actions">
                <button
                    className="list-read-button"
                    type="button"
                    aria-label={
                        article.isRead
                            ? `Mark ${label} as unread`
                            : `Mark ${label} as read`
                    }
                    title={article.isRead ? "Mark as unread" : "Mark as read"}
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
                    title={article.isSaved ? "Remove from Saved" : "Save"}
                    aria-pressed={article.isSaved}
                    onClick={() => onToggleSave(article)}
                >
                    <Star
                        aria-hidden="true"
                        size={15}
                        fill={article.isSaved ? "currentColor" : "none"}
                    />
                </button>
            </span>
        );
        return (
            <>
                {onOpenFeed && startsFeed && (
                    <FeedHeading
                        feeds={feeds}
                        article={article}
                        onOpenFeed={onOpenFeed}
                    />
                )}
                {startsStory && !preview && (
                    <StoryHeading
                        story={story}
                        showSource={!grouped}
                        onMarkRead={onMarkStoryRead}
                    />
                )}
                <div
                    className={
                        "article-list-item" +
                        `${related ? " is-related" : ""}` +
                        `${sameSource ? " same-source" : ""}` +
                        `${story?.articles.at(-1) === article ? " story-end" : ""}` +
                        `${article.isRead ? " is-read" : ""}`
                    }
                >
                    {related && <StoryMarker isRead={article.isRead} />}
                    <button
                        className="article-open-button"
                        title={
                            grouped && singleFeed ? article.title : undefined
                        }
                        ref={article.id === focusId ? focusRow : undefined}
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
                        {!grouped && (!story || story.hasThumbnails) && (
                            <ArticleListThumbnail
                                key={article.imageUrl}
                                imageUrl={article.imageUrl}
                                first={index === 0}
                            />
                        )}
                        <span
                            className="article-list-copy"
                            dir={story?.source ? undefined : "auto"}
                        >
                            <span
                                className="article-list-title"
                                dir={story?.source ? "auto" : undefined}
                                id={
                                    startsStory
                                        ? `story-title-${article.id}`
                                        : undefined
                                }
                                data-untitled={
                                    !article.title.trim() || undefined
                                }
                            >
                                {label}
                            </span>
                            <span className="article-list-meta">
                                {!grouped && !story?.source && (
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
                                {disclosure && (
                                    <RelatedHeadlines
                                        story={story}
                                        expanded={expanded.has(disclosure)}
                                        onToggle={() => toggleStory(disclosure)}
                                    />
                                )}
                                {sameSource && actions}
                                <time
                                    dateTime={date}
                                    title={
                                        grouped
                                            ? new Date(date).toLocaleString()
                                            : undefined
                                    }
                                >
                                    <bdi>
                                        {sameSource
                                            ? dateFormat.format(new Date(date))
                                            : articleDate(article)}
                                    </bdi>
                                </time>
                            </span>
                            {article.hiddenByRuleIds ? (
                                <HiddenRules
                                    ids={article.hiddenByRuleIds}
                                    listDescriptionId={`article-${article.id}-rules`}
                                />
                            ) : null}
                            {!grouped &&
                            !story &&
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
                        </span>
                    </div>
                    {!sameSource && actions}
                </div>
            </>
        );
    }

    const focusIndex = articles.findIndex((article) => article.id === focusId);
    return (
        <Virtuoso
            className="article-list"
            aria-label="Articles"
            data={articles}
            defaultItemHeight={125}
            itemContent={renderArticle}
            initialTopMostItemIndex={
                focusIndex < 0
                    ? undefined
                    : articles[focusIndex]?.storyId
                      ? { index: focusIndex, align: "center" }
                      : focusIndex
            }
            computeItemKey={articleKey}
            components={components}
            context={{
                count: articles.length,
                hasMore,
                loadingMore,
                loadMoreError,
                loadMore,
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
