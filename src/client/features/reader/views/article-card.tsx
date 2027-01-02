import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Circle, Star } from "lucide-react";
import { type ReactNode, type RefCallback, useState } from "react";
import type { Article } from "../../../../shared/types";
import {
    ArticleThumbnailPlaceholder,
    articleImageUrl,
} from "../../../ui/article-image";
import { xPostLabel } from "../../feeds/feed-format";
import { shouldShowArticleDescription } from "../article/article-content";
import {
    articleDate,
    articleLabel,
    mediaTypeLabel,
    type StoryGroup,
    storyTimeLabel,
} from "../article/article-format";
import { StoryMarker } from "../article/article-group";
import { HiddenRules } from "../article/hidden-rules";
import { LinkifiedText } from "../article/linkified-text";
import type { ArticleActions } from "../article-actions";
import type { useArticleIntent } from "../article-preload";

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

function CardActions({
    article,
    label,
    actions,
}: {
    article: Article;
    label: string;
    actions: Pick<ArticleActions, "toggleRead" | "toggleSave">;
}) {
    const ReadIcon = article.isRead ? CheckCircle2 : Circle;
    const state = article.isRead ? "unread" : "read";
    return (
        <span className="article-card-state-actions">
            <button
                className="list-read-button"
                type="button"
                aria-label={`Mark ${label} as ${state}`}
                title={`Mark as ${state}`}
                onClick={() => actions.toggleRead(article)}
            >
                <ReadIcon aria-hidden="true" size={15} />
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
                onClick={() => actions.toggleSave(article)}
            >
                <Star
                    aria-hidden="true"
                    size={15}
                    fill={article.isSaved ? "currentColor" : "none"}
                />
            </button>
        </span>
    );
}

export type ArticleCardLayout =
    | { mode: "magazine"; showYouTubeDescriptions: boolean }
    | { mode: "grouped"; singleFeed: boolean; heading: string };

export function ArticleCard({
    article,
    story,
    layout,
    actions,
    first,
    focusRow,
    onIntent,
    disclosure,
}: {
    article: Article;
    story: StoryGroup | undefined;
    layout: ArticleCardLayout;
    actions: Pick<ArticleActions, "toggleRead" | "toggleSave" | "openArticle">;
    first: boolean;
    focusRow: RefCallback<HTMLButtonElement> | undefined;
    onIntent: ReturnType<typeof useArticleIntent>;
    disclosure: ReactNode;
}) {
    const grouped = layout.mode === "grouped";
    const label = articleLabel(article).slice(
        grouped ? layout.heading.length : 0,
    );
    const related = story && !disclosure;
    const sameSource = !grouped && story?.source;
    const date = article.publishedAt ?? article.discoveredAt;
    const postLabel = xPostLabel(article.xPostKind);
    const stateActions = (
        <CardActions article={article} label={label} actions={actions} />
    );
    return (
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
                    layout.mode === "grouped" && layout.singleFeed
                        ? article.title
                        : undefined
                }
                ref={focusRow}
                type="button"
                aria-describedby={
                    article.hiddenByRuleIds
                        ? `article-${article.id}-rules`
                        : undefined
                }
                {...onIntent(article)}
                onClick={(event) =>
                    actions.openArticle(article, event.detail === 0)
                }
            >
                <span className="sr-only">Open {label}</span>
            </button>
            <div className="article-card-content">
                {!grouped && (!story || story.hasThumbnails) && (
                    <ArticleListThumbnail
                        key={article.imageUrl}
                        imageUrl={article.imageUrl}
                        first={first}
                    />
                )}
                <span className="article-list-copy">
                    <span
                        className="article-list-title"
                        dir="auto"
                        id={
                            story?.lead === article
                                ? `story-title-${article.id}`
                                : undefined
                        }
                        data-untitled={!article.title.trim() || undefined}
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
                        {postLabel && <span>{postLabel}</span>}
                        {disclosure}
                        {sameSource && stateActions}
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
                                    ? storyTimeLabel(date, story.kind)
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
                        layout.showYouTubeDescriptions,
                    ) ? (
                        <span className="article-list-summary-text" dir="auto">
                            <LinkifiedText text={article.summary} />
                        </span>
                    ) : null}
                </span>
            </div>
            {!sameSource && stateActions}
        </div>
    );
}
