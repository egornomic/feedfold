import { Check, LoaderCircle, Minus, Plus, X } from "lucide-react";
import { useMemo } from "react";
import type { AddFeedSourceType } from "../../../shared/app-routes.js";
import { feedSourceKey } from "../../../shared/feed-identity.js";
import type { Feed, Folder } from "../../../shared/types.js";
import { folderTree } from "../../library/folders.js";
import { FeedFavicon } from "../feeds/feed-favicon.js";
import { feedHost } from "../feeds/feed-format.js";
import { ADD_FEED_SOURCE_OPTIONS } from "../feeds/feed-source-options.js";
import { onboardingSources, type Suggestion } from "./onboarding-sources.js";

export function AddedFeeds({
    feeds,
    folders,
    disabled,
    onRemove,
}: {
    feeds: Feed[];
    folders: Folder[];
    disabled: boolean;
    onRemove: (feed: Feed) => void;
}) {
    const folderLabel = useMemo(() => folderTree(folders).label, [folders]);
    return (
        <ul className="onboarding-chosen" aria-label="Added feeds">
            {feeds.map((feed) => {
                const host = feedHost(feed.siteUrl ?? feed.feedUrl);
                return (
                    <li key={feed.id}>
                        <span>
                            {feed.folderId !== null && (
                                <small>{folderLabel(feed.folderId)} / </small>
                            )}
                            {feed.title} <small>{host}</small>
                        </span>
                        <button
                            className="icon-button"
                            disabled={disabled}
                            type="button"
                            aria-label={`Remove ${feed.title} from ${host}`}
                            onClick={() => onRemove(feed)}
                        >
                            <X size={16} aria-hidden="true" />
                        </button>
                    </li>
                );
            })}
        </ul>
    );
}

export function SuggestedFeeds({
    source,
    subscriptions,
    disabled,
    pendingFeedKey,
    showProgress,
    onAdd,
    onRemove,
}: {
    source: AddFeedSourceType;
    subscriptions: ReadonlyMap<string, Feed>;
    disabled: boolean;
    pendingFeedKey: string | null;
    showProgress: boolean;
    onAdd: (item: Suggestion) => void;
    onRemove: (feed: Feed) => void;
}) {
    function renderSuggestion(item: Suggestion) {
        const key = feedSourceKey(item.feedUrl);
        const feed = subscriptions.get(key);
        const working = pendingFeedKey === key;
        return (
            <li key={item.feedUrl}>
                <FeedFavicon title={item.title} iconUrl={item.iconUrl} />
                <div>
                    <strong>{item.title}</strong>
                    {item.topic}
                </div>
                <button
                    className="secondary-button onboarding-toggle"
                    type="button"
                    aria-label={`${feed ? "Remove" : "Add"} ${item.title}`}
                    aria-pressed={!!feed}
                    aria-busy={working}
                    aria-disabled={working || undefined}
                    disabled={disabled && !working}
                    onClick={
                        working
                            ? undefined
                            : () => (feed ? onRemove(feed) : onAdd(item))
                    }
                >
                    {working && showProgress ? (
                        <LoaderCircle
                            className="spin"
                            size={16}
                            aria-hidden="true"
                        />
                    ) : feed ? (
                        <>
                            <span className="onboarding-added">
                                <Check size={16} aria-hidden="true" /> Added
                            </span>
                            <span className="onboarding-remove">
                                <Minus size={16} aria-hidden="true" /> Remove
                            </span>
                        </>
                    ) : (
                        <span>
                            <Plus size={16} aria-hidden="true" /> Add
                        </span>
                    )}
                </button>
            </li>
        );
    }

    // Keep loaded icons mounted when revisiting a source.
    return (
        <div className="onboarding-suggestions">
            {ADD_FEED_SOURCE_OPTIONS.map(({ value }) => (
                <ul
                    key={value}
                    hidden={value !== source}
                    aria-labelledby="suggestions-heading"
                >
                    {onboardingSources[value].suggestions.map(renderSuggestion)}
                </ul>
            ))}
        </div>
    );
}
