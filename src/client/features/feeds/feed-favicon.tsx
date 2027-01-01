import { useState } from "react";
import type { Feed } from "../../../shared/types";
import {
    feedStatusLabel,
    type VisibleFeedStatus,
} from "../../library/feed-status";
import "./feed-favicon.css";

const feedTitleSegmenter = new Intl.Segmenter(undefined, {
    granularity: "grapheme",
});

export function FeedFavicon({
    title,
    sourceUrl,
    iconUrl,
}: {
    title: string;
    sourceUrl?: string | undefined;
    iconUrl?: string;
}) {
    const faviconUrl =
        iconUrl ??
        (sourceUrl ? new URL("/favicon.ico", sourceUrl).toString() : null);
    const [result, setResult] = useState<{ url: string; loaded: boolean }>();
    const loaded = result?.url === faviconUrl ? result.loaded : undefined;
    const loading = iconUrl && loaded === undefined;
    const firstGrapheme = feedTitleSegmenter
        .segment(title.trim())
        [Symbol.iterator]()
        .next().value?.segment;
    const fallbackLabel = firstGrapheme?.toLocaleUpperCase() ?? "•";

    return (
        <span className="feed-favicon" aria-hidden="true">
            {loading && <span>{fallbackLabel}</span>}
            {faviconUrl && loaded !== false ? (
                <img
                    src={faviconUrl}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onLoad={
                        iconUrl
                            ? () => setResult({ url: faviconUrl, loaded: true })
                            : undefined
                    }
                    onError={() =>
                        setResult({ url: faviconUrl, loaded: false })
                    }
                />
            ) : (
                fallbackLabel
            )}
        </span>
    );
}

export function FeedSourceIcon({
    feed,
    sourceUrl,
    status,
}: {
    feed: Feed;
    sourceUrl: string;
    status?: VisibleFeedStatus;
}) {
    return (
        <span className="feed-source-icon">
            <FeedFavicon title={feed.title} sourceUrl={sourceUrl} />
            {status && status !== "healthy" ? (
                <span
                    className="feed-health-dot"
                    data-status={status}
                    role="img"
                    aria-label={feedStatusLabel(feed)}
                />
            ) : null}
        </span>
    );
}
