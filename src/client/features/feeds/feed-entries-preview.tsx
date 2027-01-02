import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import type { WebFeedCandidate } from "../../../shared/api/web-feeds";
import {
    type FeedChoices,
    type FeedPreview,
    type FeedPreviewArticle,
    selectedPreview,
} from "../../../shared/feed-preview";
import {
    ArticleThumbnailPlaceholder,
    articleImageUrl,
} from "../../ui/article-image";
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
type PreviewKind = "posts" | "videos" | "entries";

function PreviewEntry({
    article,
    kind,
}: {
    article: FeedPreviewArticle;
    kind: PreviewKind;
}) {
    const { imageUrl, url, publishedAt } = article;
    const author = kind === "videos" ? null : article.author;
    const title =
        article.title ||
        article.summary ||
        (kind === "posts" && imageUrl ? "Image post" : "Untitled entry");
    const heading = (
        <span dir="auto" title={title}>
            {title}
        </span>
    );
    const summary = kind === "videos" ? "" : article.summary.trim();
    const label = article.isShort
        ? "Short"
        : article.xThreadSize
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
                    <FeedLink
                        className="feed-preview-article-title with-inline-icon"
                        href={url}
                    >
                        {heading}
                    </FeedLink>
                ) : (
                    <strong className="feed-preview-article-title with-inline-icon">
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

export function FeedEntriesPreview(
    props:
        | { preview: FeedPreview; choices: FeedChoices }
        | { candidate: WebFeedCandidate },
) {
    const preview = "preview" in props ? props.preview : null;
    const { articles, totalArticles: total } =
        "candidate" in props
            ? {
                  articles: props.candidate.articles,
                  totalArticles: props.candidate.itemCount,
              }
            : selectedPreview(props.preview, props.choices);
    let emptyMessage: string;
    let kind: PreviewKind;
    let count: string;
    if (preview?.shorts) {
        kind = "videos";
        const uploads = preview.totalArticles + preview.shorts.totalArticles;
        count = `${total} of ${uploads} ${uploads === 1 ? "upload" : "uploads"}`;
        emptyMessage = uploads
            ? "All recent uploads are Shorts. You can still subscribe to get the next regular video."
            : "This channel has no recent uploads.";
    } else if (preview?.xExtras) {
        kind = "posts";
        count = `${total} matching ${total === 1 ? "post" : "posts"}`;
        emptyMessage = "No recent posts match these choices.";
    } else {
        kind = "entries";
        emptyMessage = preview
            ? "This feed has no entries to preview."
            : "This group has no entries that can be previewed.";
        count = `${total} ${total === 1 ? "entry" : "entries"} in this feed`;
    }
    return (
        <>
            <div className="feed-preview-list-heading">
                <h4>Recent {kind}</h4>
                <span aria-live="polite">{count}</span>
            </div>
            {articles.length > 0 ? (
                <ol className="feed-preview-articles" data-kind={kind}>
                    {articles.map((article) => (
                        <PreviewEntry
                            key={`${article.url ?? ""}\u0000${article.publishedAt ?? ""}\u0000${article.title}`}
                            article={article}
                            kind={kind}
                        />
                    ))}
                </ol>
            ) : (
                <p className="feed-preview-empty">{emptyMessage}</p>
            )}
        </>
    );
}
