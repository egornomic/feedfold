import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import type { FeedPreviewArticle } from "../../../shared/types";
import { articleImageUrl } from "../reader/article/article-image-url";
import { ArticleThumbnailPlaceholder } from "../reader/article/article-thumbnail-placeholder";
import { xPostLabel } from "./feed-format";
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

export function FeedLink({
    href,
    children = href,
    className,
    iconSize = 12,
}: {
    href: string;
    children?: ReactNode;
    className?: string;
    iconSize?: number;
}) {
    return (
        <a className={className} href={href} target="_blank" rel="noreferrer">
            {children}
            <ExternalLink aria-hidden="true" size={iconSize} />
        </a>
    );
}

const previewDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function PreviewEntry({
    article,
    xPosts,
}: {
    article: FeedPreviewArticle;
    xPosts: boolean;
}) {
    const { imageUrl, url, author, publishedAt } = article;
    const title =
        article.title ||
        article.summary ||
        (xPosts && imageUrl ? "Image post" : "Untitled entry");
    const heading = (
        <span dir="auto" title={title}>
            {title}
        </span>
    );
    const summary = article.summary.trim();
    const label = article.xThreadSize
        ? `${article.xThreadSize} posts`
        : xPostLabel(article.xPostKind);
    return (
        <li className="feed-preview-article">
            {imageUrl ? (
                <img
                    className="feed-preview-article-image"
                    src={articleImageUrl(imageUrl)}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                />
            ) : (
                <span className="feed-preview-article-image" aria-hidden="true">
                    <ArticleThumbnailPlaceholder />
                </span>
            )}
            <div>
                {url ? (
                    <FeedLink className="feed-preview-article-title" href={url}>
                        {heading}
                    </FeedLink>
                ) : (
                    <strong className="feed-preview-article-title">
                        {heading}
                    </strong>
                )}
                {(label || author || publishedAt) && (
                    <div className="feed-preview-article-meta">
                        {label && (
                            <span>
                                {label}
                                {(author || publishedAt) && " ·"}
                            </span>
                        )}
                        {author && <bdi>{author}</bdi>}
                        {author && publishedAt && (
                            <span aria-hidden="true">·</span>
                        )}
                        {publishedAt && (
                            <time dateTime={publishedAt}>
                                {previewDate.format(new Date(publishedAt))}
                            </time>
                        )}
                    </div>
                )}
                {summary && summary !== title.trim() && (
                    <p dir="auto" title={summary}>
                        {summary}
                    </p>
                )}
            </div>
        </li>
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
                    {articles.map((article) => (
                        <PreviewEntry
                            key={`${article.url ?? ""}\u0000${article.publishedAt ?? ""}\u0000${article.title}`}
                            article={article}
                            xPosts={xPosts}
                        />
                    ))}
                </ol>
            ) : (
                <p className="feed-preview-empty">{emptyMessage}</p>
            )}
        </>
    );
}
