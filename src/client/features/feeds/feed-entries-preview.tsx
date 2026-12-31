import { ExternalLink } from "lucide-react";
import type { FeedPreviewArticle } from "../../../shared/types";
import { articleImageUrl } from "../reader/article/article-image-url";
import { ArticleThumbnailPlaceholder } from "../reader/article/article-thumbnail-placeholder";
import "./feed-entries-preview.css";

export function FeedPreviewSkeleton({ web }: { web: boolean }) {
    return (
        <div className="feed-preview-skeleton" aria-hidden="true">
            {web ? (
                <div className="web-selection-skeleton">
                    <div className="skeleton-line wide" />
                    <div className="skeleton-line short" />
                </div>
            ) : null}
            <div className="preview-heading-skeleton">
                <div className="skeleton-line short" />
                <div className="skeleton-line" />
            </div>
            <div className="feed-preview-articles">
                {[0, 1, 2].map((key) => (
                    <div key={key} className="feed-preview-article">
                        <div className="feed-preview-article-image" />
                        <div>
                            <div className="skeleton-line wide" />
                            <div className="skeleton-line short" />
                            <div className="skeleton-line" />
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}

export function FeedEntriesPreview({
    articles,
    totalEntries,
    xPosts = false,
    emptyMessage = xPosts
        ? "No recent posts match these choices."
        : "This feed has no entries to preview.",
}: {
    articles: FeedPreviewArticle[];
    totalEntries: number;
    xPosts?: boolean;
    emptyMessage?: string;
}) {
    return (
        <>
            <div className="feed-preview-list-heading">
                <h4>{xPosts ? "Recent posts" : "Recent entries"}</h4>
                <span aria-live="polite">
                    {xPosts
                        ? `${totalEntries} matching ${totalEntries === 1 ? "post" : "posts"}`
                        : `${totalEntries} ${totalEntries === 1 ? "entry" : "entries"} in this feed`}
                </span>
            </div>
            {articles.length > 0 ? (
                <ol className="feed-preview-articles">
                    {articles.map((article) => {
                        const title =
                            article.title ||
                            article.summary ||
                            (xPosts && article.imageUrl
                                ? "Image post"
                                : "Untitled entry");
                        const summary = article.summary.trim();
                        const label = article.xThreadSize
                            ? `${article.xThreadSize} posts`
                            : article.xPostKind === "reply"
                              ? "Reply"
                              : article.xPostKind === "repost"
                                ? "Retweet"
                                : null;

                        return (
                            <li
                                className="feed-preview-article"
                                key={
                                    `${article.url ?? ""}\u0000` +
                                    `${article.publishedAt ?? ""}\u0000` +
                                    `${article.title}`
                                }
                            >
                                {article.imageUrl ? (
                                    <img
                                        className="feed-preview-article-image"
                                        src={articleImageUrl(article.imageUrl)}
                                        alt=""
                                        loading="lazy"
                                        referrerPolicy="no-referrer"
                                    />
                                ) : (
                                    <span
                                        className="feed-preview-article-image is-placeholder"
                                        aria-hidden="true"
                                    >
                                        <ArticleThumbnailPlaceholder />
                                    </span>
                                )}
                                <div>
                                    {article.url ? (
                                        <a
                                            className="feed-preview-article-title"
                                            href={article.url}
                                            target="_blank"
                                            rel="noreferrer"
                                        >
                                            <span dir="auto" title={title}>
                                                {title}
                                            </span>
                                            <ExternalLink
                                                aria-hidden="true"
                                                size={12}
                                            />
                                        </a>
                                    ) : (
                                        <strong className="feed-preview-article-title">
                                            <span dir="auto" title={title}>
                                                {title}
                                            </span>
                                        </strong>
                                    )}
                                    {label ||
                                    article.author ||
                                    article.publishedAt ? (
                                        <div className="feed-preview-article-meta">
                                            {label && (
                                                <span>
                                                    {label}
                                                    {(article.author ||
                                                        article.publishedAt) &&
                                                        " ·"}
                                                </span>
                                            )}
                                            {article.author ? (
                                                <bdi>{article.author}</bdi>
                                            ) : null}
                                            {article.author &&
                                            article.publishedAt ? (
                                                <span aria-hidden="true">
                                                    ·
                                                </span>
                                            ) : null}
                                            {article.publishedAt ? (
                                                <time
                                                    dateTime={
                                                        article.publishedAt
                                                    }
                                                >
                                                    {new Intl.DateTimeFormat(
                                                        undefined,
                                                        { dateStyle: "medium" },
                                                    ).format(
                                                        new Date(
                                                            article.publishedAt,
                                                        ),
                                                    )}
                                                </time>
                                            ) : null}
                                        </div>
                                    ) : null}
                                    {summary && summary !== title.trim() ? (
                                        <p dir="auto" title={summary}>
                                            {summary}
                                        </p>
                                    ) : null}
                                </div>
                            </li>
                        );
                    })}
                </ol>
            ) : (
                <p className="feed-preview-empty">{emptyMessage}</p>
            )}
        </>
    );
}
