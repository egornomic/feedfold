import { useState } from "react";
import "./feed-favicon.css";

const feedTitleSegmenter = new Intl.Segmenter(undefined, {
    granularity: "grapheme",
});

export function FeedFavicon({
    title,
    sourceUrl,
}: {
    title: string;
    sourceUrl: string | undefined;
}) {
    const faviconUrl = sourceUrl
        ? new URL("/favicon.ico", sourceUrl).toString()
        : null;
    const [failedFavicon, setFailedFavicon] = useState<string | null>(null);
    const firstGrapheme = feedTitleSegmenter
        .segment(title.trim())
        [Symbol.iterator]()
        .next().value?.segment;
    const fallbackLabel = firstGrapheme?.toLocaleUpperCase() ?? "•";

    return (
        <span className="feed-favicon" aria-hidden="true">
            <span className="feed-source-icon-fallback">{fallbackLabel}</span>
            {faviconUrl && failedFavicon !== faviconUrl ? (
                <img
                    className="feed-source-favicon"
                    src={faviconUrl}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() => setFailedFavicon(faviconUrl)}
                />
            ) : null}
        </span>
    );
}
