import { type ReactNode, useCallback, useEffect, useRef } from "react";
import {
    type ContextProp,
    type ItemProps,
    type ListProps,
    Virtuoso,
    type VirtuosoHandle,
} from "react-virtuoso";
import type { Feed } from "../../../shared/types";
import { visibleFeedStatus } from "../../library/feed-status";
import { useFeedDrag } from "./feed-drag";

interface FeedListContext {
    variant: "subscriptions" | "branch";
    count: number;
}

function FeedRows({
    context,
    ...props
}: ListProps<HTMLUListElement> & ContextProp<FeedListContext>) {
    return context.variant === "subscriptions" ? (
        <ul
            {...props}
            className="feed-management-rows"
            aria-label="Subscriptions"
        />
    ) : (
        <ul {...props} className="feed-branch-rows" />
    );
}

function FeedRow({
    item,
    context,
    ...props
}: ItemProps<Feed> & ContextProp<FeedListContext>) {
    const subscription = context.variant === "subscriptions";
    return (
        <li
            {...props}
            className={subscription ? "feed-management-row" : undefined}
            data-feed-status={
                subscription ? visibleFeedStatus(item) : undefined
            }
            aria-posinset={props["data-item-index"] + 1}
            aria-setsize={context.count}
        />
    );
}

export function FeedList({
    variant,
    feeds,
    scrollParent,
    children,
}: {
    variant: FeedListContext["variant"];
    feeds: Feed[];
    scrollParent: HTMLElement | null;
    children: (feed: Feed) => ReactNode;
}) {
    const list = useRef<VirtuosoHandle>(null);
    const { focusAfterMove } = useFeedDrag();
    const focusIndex = focusAfterMove
        ? feeds.findIndex(
              (feed) =>
                  feed.id === focusAfterMove.feedId &&
                  feed.folderId === focusAfterMove.folderId,
          )
        : -1;
    // An open branch can scroll immediately. A newly expanded branch first
    // needs to measure its rows, then the moved feed can receive focus.
    const revealMovedFeed = useCallback(() => {
        if (focusIndex >= 0) {
            list.current?.scrollIntoView({ index: focusIndex });
        }
    }, [focusIndex]);
    useEffect(revealMovedFeed, [revealMovedFeed]);

    if (variant === "branch" && feeds.length <= 50) {
        return feeds.map((feed) => <li key={feed.id}>{children(feed)}</li>);
    }
    if (!scrollParent) {
        return null;
    }
    const rows = (
        <Virtuoso
            ref={list}
            customScrollParent={scrollParent}
            components={{ List: FeedRows, Item: FeedRow }}
            data={feeds}
            context={{ variant, count: feeds.length }}
            computeItemKey={(_, feed) => feed.id}
            totalListHeightChanged={revealMovedFeed}
            initialItemCount={Math.min(12, feeds.length)}
            minOverscanItemCount={5}
            itemContent={(_, feed) => children(feed)}
        />
    );
    return variant === "branch" ? <li role="presentation">{rows}</li> : rows;
}
