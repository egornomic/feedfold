import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Play } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Article } from "../../../../shared/types";
import { xPostId } from "../../../../shared/x";
import { errorMessage } from "../../../api/api";
import {
    telegramArticleMediaQuery,
    xArticleMediaQuery,
} from "../../../api/query";
import { articleImageUrl } from "./article-image-url";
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

function ArticleVideo({
    media,
    label,
    className,
}: {
    media: {
        sourceUrl: string;
        posterUrl: string | null;
        aspectRatio: number | null;
    };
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

    if (mediaQuery.isPending) {
        const pending = <PendingMedia article={article} />;
        return portalTarget ? createPortal(pending, portalTarget) : pending;
    }
    const isQuotedPostVideo = xPostId(article.url) !== postId;
    if (mediaQuery.isError) {
        const error = (
            <div className="x-media-state x-media-error" role="alert">
                <span className="error-message">
                    <AlertTriangle aria-hidden="true" size={16} />
                    {errorMessage(mediaQuery.error)}
                </span>
                <button
                    className="secondary-button"
                    type="button"
                    onClick={() => void mediaQuery.refetch()}
                >
                    Try again
                </button>
                <a
                    href={`https://x.com/i/status/${postId}`}
                    target="_blank"
                    rel="noreferrer"
                >
                    Open on X
                </a>
            </div>
        );
        return portalTarget ? createPortal(error, portalTarget) : error;
    }

    const video = (
        <ArticleVideo
            className="x-video-player"
            media={mediaQuery.data}
            label={
                isQuotedPostVideo
                    ? "X video from quoted post"
                    : `X video from ${article.author ?? "this post"}`
            }
        />
    );
    return portalTarget ? createPortal(video, portalTarget) : video;
}

export function TelegramPostMedia({ article }: { article: Article }) {
    const mediaQuery = useQuery(telegramArticleMediaQuery(article.id));
    const [lightbox, setLightbox] = useState<ImageLightboxState | null>(null);
    if (mediaQuery.isPending) {
        return <PendingMedia article={article} />;
    }
    if (mediaQuery.isError) {
        return (
            <div
                className="telegram-media-state telegram-media-error"
                role="alert"
            >
                <span className="error-message">
                    <AlertTriangle aria-hidden="true" size={16} />
                    {errorMessage(mediaQuery.error)}
                </span>
                <button
                    className="secondary-button"
                    type="button"
                    onClick={() => void mediaQuery.refetch()}
                >
                    Try again
                </button>
            </div>
        );
    }
    if (mediaQuery.data.items.length === 0) {
        return null;
    }

    const multiple = mediaQuery.data.items.length > 1;
    const galleryImages: ImageLightboxItem[] = mediaQuery.data.items
        .filter((item) => item.kind === "image")
        .map((item, index, images) => ({
            src: articleImageUrl(item.sourceUrl),
            alt: `Telegram post image ${index + 1} of ${images.length}`,
        }));
    return (
        <>
            <section
                className={`telegram-media-gallery${multiple ? " is-grouped" : ""}`}
                aria-label="Telegram post media"
            >
                {mediaQuery.data.items.map((item, index) => {
                    const label =
                        `Telegram post ${item.kind} ` +
                        `${index + 1} of ` +
                        `${mediaQuery.data.items.length}`;
                    if (item.kind === "image") {
                        const galleryIndex = mediaQuery.data.items
                            .slice(0, index)
                            .filter(
                                (candidate) => candidate.kind === "image",
                            ).length;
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
                                        index: galleryIndex,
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

export function ArticleMediaPlayer({ article }: { article: Article }) {
    const media = article.media;
    const player = useRef<HTMLDivElement>(null);
    const [ready, setReady] = useState(!media?.thumbnailUrl);
    useEffect(() => {
        const element = player.current;
        if (!element || ready) {
            return;
        }
        // A stream needs only the thumbnail until Play. Keep preparing the
        // adjacent players in advance in the single-article reader.
        if (!element.closest(".expanded-stream")) {
            setReady(true);
        }
    }, [ready]);
    const [interactive, setInteractive] = useState(false);
    const [loaded, setLoaded] = useState(false);
    if (!media) {
        return null;
    }
    const playerUrl = interactive
        ? `${media.embedUrl}?autoplay=1&playsinline=1`
        : media.embedUrl;
    return (
        <div ref={player} className={`article-media-player ${media.type}`}>
            {ready || interactive ? (
                <iframe
                    src={playerUrl}
                    onLoad={() => setLoaded(true)}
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
            ) : null}
            {!loaded && media.thumbnailUrl ? (
                <img
                    className="article-media-preview"
                    referrerPolicy="no-referrer"
                    decoding="async"
                    onError={() => setReady(true)}
                    src={articleImageUrl(media.thumbnailUrl)}
                    alt=""
                />
            ) : null}
            {!interactive ? (
                <button
                    className={
                        ready
                            ? "article-media-swipe-surface"
                            : "article-media-play"
                    }
                    type="button"
                    aria-label={`Play ${article.title || "video"}`}
                    data-article-swipe-surface
                    onClick={() => setInteractive(true)}
                >
                    {!ready ? (
                        <Play
                            aria-hidden="true"
                            size={52}
                            fill="currentColor"
                        />
                    ) : null}
                </button>
            ) : null}
        </div>
    );
}
