import { CheckCheck, ChevronDown, ChevronUp, Layers } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import {
    type ContextProp,
    type ItemProps,
    type ListProps,
    Virtuoso,
} from "react-virtuoso";
import type { Article, BootstrapData, Feed } from "../../../../shared/types";
import { FeedFavicon } from "../../feeds/feed-favicon";
import {
    type StoryGroup,
    sharedListHeading,
    storyLabel,
} from "../article/article-format";
import type { ArticleActions } from "../article-actions";
import { useArticleIntent } from "../article-preload";
import type { ArticleQueueController } from "../article-queue";
import { useMarkReadOnScroll } from "../interaction/reading-position";
import { ArticleCard, type ArticleCardLayout } from "./article-card";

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

function FeedHeading({
    article: { feedId, feedTitle },
    feed,
    onOpenFeed,
}: {
    article: Article;
    feed: Feed | undefined;
    onOpenFeed: (id: number) => void;
}) {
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
                aria-describedby={`story-title-${story.lead.id}`}
                aria-disabled={read}
                onClick={read ? undefined : () => onMarkRead(story.articles)}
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
            aria-describedby={`story-title-${story.lead.id}`}
            aria-label={`${expanded ? "Hide" : "Show"} ${count} related ${story.kind}${count === 1 ? "" : "s"}`}
            onClick={onToggle}
        >
            +{count} related
            <Icon aria-hidden="true" size={14} />
        </button>
    );
}

export function ArticleList({
    enabled,
    queue,
    actions,
    bootstrap: { feeds, settings },
    singleFeed,
    focusArticleId,
    hasMore,
    onOpenFeed,
}: {
    enabled: boolean;
    queue: ArticleQueueController;
    actions: ArticleActions;
    bootstrap: BootstrapData;
    singleFeed: boolean;
    focusArticleId: number | undefined;
    hasMore: boolean;
    onOpenFeed: (id: number) => void;
}) {
    const { articles: rows, stories, loadingMore, loadMoreError } = queue;
    const { clearKeyboardFocus } = actions;
    const onIntent = useArticleIntent();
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
                    clearKeyboardFocus();
                });
            });
            return () => cancelAnimationFrame(frame);
        },
        [clearKeyboardFocus],
    );

    const grouped = queue.readingMode === "grouped";
    const feedsById = useMemo(
        () => (grouped ? new Map(feeds.map((feed) => [feed.id, feed])) : null),
        [feeds, grouped],
    );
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
    const visibleId = useCallback(
        (id: number) => {
            const lead = stories.get(id)?.lead;
            return preview && lead?.storyId && !expanded.has(lead.storyId)
                ? lead.id
                : id;
        },
        [preview, stories, expanded],
    );
    const articles = useMemo(
        () => (preview ? rows.filter(({ id }) => visibleId(id) === id) : rows),
        [preview, rows, visibleId],
    );
    const focusId = focusArticleId && visibleId(focusArticleId);
    const layout: ArticleCardLayout = grouped
        ? {
              mode: "grouped",
              singleFeed,
              heading: singleFeed ? sharedListHeading(articles) : "",
          }
        : {
              mode: "magazine",
              showYouTubeDescriptions: settings.showYouTubeDescriptions,
          };
    const scrollerRef = useMarkReadOnScroll(
        articles,
        enabled && !grouped && settings.markReadOnScroll,
        actions.markPassedArticlesRead,
    );
    function loadMore() {
        if (enabled && hasMore && !loadingMore) {
            void queue.loadMoreArticles();
        }
    }

    function renderArticle(index: number, article: Article) {
        const story = stories.get(article.id);
        const startsStory = story?.lead === article;
        const disclosure = preview && startsStory && article.storyId;
        const previous = articles[index - 1];
        const startsFeed =
            previous?.feedId !== article.feedId ||
            (article.feedId === null &&
                previous?.feedTitle !== article.feedTitle);
        return (
            <>
                {grouped && startsFeed && (
                    <FeedHeading
                        feed={
                            article.feedId === null
                                ? undefined
                                : feedsById?.get(article.feedId)
                        }
                        article={article}
                        onOpenFeed={onOpenFeed}
                    />
                )}
                {startsStory && !preview && (
                    <StoryHeading
                        story={story}
                        showSource={!grouped}
                        onMarkRead={actions.markVisibleRead}
                    />
                )}
                <ArticleCard
                    article={article}
                    layout={layout}
                    story={story}
                    actions={actions}
                    first={index === 0}
                    focusRow={article.id === focusId ? focusRow : undefined}
                    onIntent={onIntent}
                    disclosure={
                        disclosure && (
                            <RelatedHeadlines
                                story={story}
                                expanded={expanded.has(disclosure)}
                                onToggle={() => toggleStory(disclosure)}
                            />
                        )
                    }
                />
            </>
        );
    }

    const focusIndex =
        focusId === undefined
            ? -1
            : articles.findIndex((article) => article.id === focusId);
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
