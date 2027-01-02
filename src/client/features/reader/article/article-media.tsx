import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Article, PostMedia } from "../../../../shared/types";
import { xPostId } from "../../../../shared/x";
import {
    telegramArticleMediaQuery,
    xArticleMediaQuery,
} from "../../../library/queries";
import { articleImageUrl } from "../../../ui/article-image";
import { errorMessage } from "../../../ui/error-message.js";
import {
    ImageLightbox,
    type ImageLightboxItem,
    type ImageLightboxState,
} from "./image-lightbox";

function PendingMedia({ article }: { article: Article }) {
    return article.imageUrl ? (
        <div className="article-media-placeholder" aria-busy="true" />
    ) : null;
}

function MediaError({
    error,
    onRetry,
    children,
}: {
    error: Error;
    onRetry: () => void;
    children?: ReactNode;
}) {
    return (
        <div className="post-media-error" role="alert">
            <span className="error-message with-inline-icon">
                <AlertTriangle aria-hidden="true" size={16} />
                {errorMessage(error)}
            </span>
            <div className="post-media-actions">
                <button
                    className="secondary-button"
                    type="button"
                    onClick={onRetry}
                >
                    Try again
                </button>
                {children}
            </div>
        </div>
    );
}

function ArticleVideo({
    media,
    label,
    className,
}: {
    media: PostMedia;
    label: string;
    className?: string;
}) {
    return (
        // biome-ignore lint/a11y/useMediaCaption: Remote media has no caption tracks.
        <video
            className={className}
            src={articleImageUrl(media.sourceUrl)}
            poster={
                media.posterUrl ? articleImageUrl(media.posterUrl) : undefined
            }
            aria-label={label}
            style={
                media.aspectRatio
                    ? { aspectRatio: media.aspectRatio }
                    : undefined
            }
            controls
            playsInline
            preload={media.posterUrl ? "none" : "metadata"}
        />
    );
}

export function XPostVideo({
    article,
    postId,
    targetId,
}: {
    article: Article;
    postId: string;
    targetId: string | null;
}) {
    const mediaQuery = useQuery(xArticleMediaQuery(article.id, postId));
    const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
    useLayoutEffect(() => {
        setPortalTarget(
            targetId && article.feedContentHtml
                ? document.getElementById(targetId)
                : null,
        );
    }, [article.feedContentHtml, targetId]);

    let content: ReactNode;
    if (mediaQuery.isPending) {
        content = <PendingMedia article={article} />;
    } else if (mediaQuery.isError) {
        content = (
            <MediaError
                error={mediaQuery.error}
                onRetry={() => void mediaQuery.refetch()}
            >
                <a
                    href={`https://x.com/i/status/${postId}`}
                    target="_blank"
                    rel="noreferrer"
                >
                    Open on X
                </a>
            </MediaError>
        );
    } else {
        content = (
            <ArticleVideo
                className="x-video-player"
                media={mediaQuery.data}
                label={
                    xPostId(article.url) !== postId
                        ? "X video from quoted post"
                        : `X video from ${article.author ?? "this post"}`
                }
            />
        );
    }
    return portalTarget ? createPortal(content, portalTarget) : content;
}

export function TelegramPostMedia({ article }: { article: Article }) {
    const mediaQuery = useQuery(telegramArticleMediaQuery(article.id));
    const [lightbox, setLightbox] = useState<ImageLightboxState | null>(null);
    if (mediaQuery.isPending) {
        return <PendingMedia article={article} />;
    }
    if (mediaQuery.isError) {
        return (
            <MediaError
                error={mediaQuery.error}
                onRetry={() => void mediaQuery.refetch()}
            />
        );
    }
    const { items } = mediaQuery.data;
    if (!items.length) {
        return null;
    }
    const photos = items.filter((item) => item.kind === "image");
    const galleryImages: ImageLightboxItem[] = photos.map((photo, index) => ({
        src: articleImageUrl(photo.sourceUrl),
        alt: `Telegram post image ${index + 1} of ${photos.length}`,
    }));

    return (
        <>
            <section
                className={`telegram-media-gallery${items.length > 1 ? " is-grouped" : ""}`}
                aria-label="Telegram post media"
            >
                {items.map((item, index) => {
                    const label = `Telegram post ${item.kind} ${index + 1} of ${items.length}`;
                    if (item.kind === "image") {
                        return (
                            <button
                                key={item.sourceUrl}
                                className="telegram-image-lightbox-trigger"
                                type="button"
                                data-image-lightbox-trigger
                                aria-label={`Enlarge image: ${label}`}
                                onClick={(event) =>
                                    setLightbox({
                                        images: galleryImages,
                                        index: photos.indexOf(item),
                                        returnFocus: event.currentTarget,
                                    })
                                }
                            >
                                <img
                                    src={articleImageUrl(item.sourceUrl)}
                                    alt=""
                                    loading="lazy"
                                    decoding="async"
                                    data-image-lightbox-trigger
                                />
                            </button>
                        );
                    }
                    return (
                        <ArticleVideo
                            key={item.sourceUrl}
                            media={item}
                            label={label}
                        />
                    );
                })}
            </section>
            {lightbox ? (
                <ImageLightbox
                    state={lightbox}
                    onClose={() => setLightbox(null)}
                />
            ) : null}
        </>
    );
}

// Leaving a page must stop cross-origin playback immediately. Replace the
// frame once on departure and keep the new player on the return trip.
export function ArticleMediaPlayer({
    article,
    active,
}: {
    article: Article;
    active: boolean;
}) {
    const [session, setSession] = useState({ active, key: 0 });
    if (session.active !== active) {
        setSession({ active, key: active ? session.key : session.key + 1 });
    }
    return <EmbeddedPlayer key={session.key} article={article} />;
}

function EmbeddedPlayer({ article }: { article: Article }) {
    const media = article.media;
    const [showPreview, setShowPreview] = useState(true);
    const [interactive, setInteractive] = useState(false);
    if (!media) {
        return null;
    }
    const preview = showPreview && media.thumbnailUrl;
    const playerUrl = interactive
        ? `${media.embedUrl}?autoplay=1&playsinline=1`
        : media.embedUrl;
    return (
        <div className={`article-media-player ${media.type}`}>
            <iframe
                src={playerUrl}
                onLoad={() => setShowPreview(false)}
                title={`Play ${article.title}`}
                loading="lazy"
                referrerPolicy="strict-origin-when-cross-origin"
                allow={
                    "accelerometer; autoplay; clipboard-write; " +
                    "encrypted-media; gyroscope; picture-in-picture; " +
                    "web-share"
                }
                allowFullScreen
            />
            {preview ? (
                <img
                    className="article-media-preview"
                    referrerPolicy="no-referrer"
                    decoding="async"
                    onError={() => setShowPreview(false)}
                    src={articleImageUrl(preview)}
                    alt=""
                />
            ) : null}
            {!interactive ? (
                <button
                    className="article-media-swipe-surface"
                    type="button"
                    aria-label={`Play ${article.title || "video"}`}
                    data-article-swipe-surface
                    onClick={() => setInteractive(true)}
                />
            ) : null}
        </div>
    );
}
