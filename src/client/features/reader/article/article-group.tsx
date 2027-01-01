import {
    ArrowRight,
    ArrowRightToLine,
    Check,
    ChevronDown,
    ChevronRight,
    ChevronUp,
    Layers,
    List,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { Article } from "../../../../shared/types";
import { articleImageUrl } from "../../../ui/article-image";
import { readerShortcuts } from "../../navigation/shortcuts";
import { articleLabel, type StoryGroup, storyLabel } from "./article-format";

const POST_PREVIEWS = 3;

export function StoryMarker({
    isRead,
    current = false,
}: {
    isRead: boolean;
    current?: boolean;
}) {
    return (
        <span className="story-marker" aria-hidden="true">
            {current ? (
                <ChevronRight size={16} />
            ) : isRead ? (
                <Check size={14} color="var(--muted)" />
            ) : null}
        </span>
    );
}

export function ArticleGroup({
    story,
    article,
    hasNext,
    singleKeyShortcuts,
    onOpen,
    onAdvance,
}: {
    story: StoryGroup;
    article: Article;
    hasNext: boolean;
    singleKeyShortcuts: boolean;
    onOpen: (article: Article, keyboard: boolean) => void;
    onAdvance: (step: 1 | "skip", keyboard: boolean) => void;
}) {
    const [expanded, setExpanded] = useState(false);
    const list = useRef<HTMLOListElement>(null);
    const index = story.articles.findIndex((row) => row.id === article.id);
    const position = index + 1;
    const remaining = story.articles.length - position;
    const post = story.kind === "post";
    const compact = post && !expanded;
    // Keep a neighbour on each side, filling all three rows at either end.
    const start = Math.max(
        0,
        Math.min(index - 1, story.articles.length - POST_PREVIEWS),
    );
    const rows = compact
        ? story.articles.slice(start, start + POST_PREVIEWS)
        : story.articles;
    const listId = `article-${article.id}-group`;
    const Chevron = expanded ? ChevronUp : ChevronDown;
    const progress = (
        <>
            <Layers aria-hidden="true" size={16} />
            <span id={`${listId}-position`}>
                {position} of {storyLabel(story)}
            </span>
        </>
    );
    useLayoutEffect(() => {
        const container = list.current;
        const current = container?.children[index];
        if (expanded && container && current instanceof HTMLElement) {
            // Scroll only the expanded list. Keep the article in place.
            container.scrollTop =
                current.offsetTop -
                (container.clientHeight - current.offsetHeight) / 2;
        }
    }, [expanded, index]);

    const Icon = remaining ? ArrowRightToLine : hasNext ? ArrowRight : List;
    const action = remaining
        ? `Skip ${remaining} ${story.kind}${remaining === 1 ? "" : "s"}`
        : hasNext
          ? "Next article"
          : "Back to feed";
    const shortcut = remaining
        ? `Shift+${readerShortcuts.next}`
        : readerShortcuts.next;

    return (
        <nav
            className={post ? "article-group post-group" : "article-group"}
            aria-label="In this group"
        >
            <div className="story-bar">
                {post ? (
                    <button
                        className="post-group-toggle"
                        type="button"
                        aria-expanded={expanded}
                        aria-controls={listId}
                        title={
                            expanded
                                ? "Show compact previews"
                                : "Show all post previews"
                        }
                        onClick={() => setExpanded(!expanded)}
                    >
                        {progress}
                        <Chevron aria-hidden="true" size={14} />
                    </button>
                ) : (
                    <span>{progress}</span>
                )}
                <button
                    type="button"
                    aria-label={action}
                    aria-keyshortcuts={
                        singleKeyShortcuts ? shortcut : undefined
                    }
                    title={remaining ? "Mark skipped items as read" : undefined}
                    onClick={(event) =>
                        onAdvance(remaining ? "skip" : 1, event.detail === 0)
                    }
                >
                    <Icon aria-hidden="true" size={16} />
                    {action}
                    {singleKeyShortcuts && (
                        <kbd>
                            {remaining
                                ? `⇧ ${readerShortcuts.next}`
                                : readerShortcuts.next}
                        </kbd>
                    )}
                </button>
            </div>
            <ol
                id={listId}
                ref={list}
                data-compact={compact || undefined}
                data-article-swipe-surface
            >
                {rows.map((row, offset) => {
                    const current = row.id === article.id;
                    const title = (
                        <>
                            <StoryMarker
                                isRead={row.isRead}
                                current={current}
                            />
                            <span className={post ? "post-preview" : undefined}>
                                {!story.source && (
                                    <bdi className="story-source">
                                        {row.feedTitle}
                                    </bdi>
                                )}
                                {post && !row.summary && row.imageUrl && (
                                    <img
                                        src={articleImageUrl(row.imageUrl)}
                                        referrerPolicy="no-referrer"
                                        alt=""
                                    />
                                )}
                                <bdi>{articleLabel(row)}</bdi>
                            </span>
                        </>
                    );
                    return (
                        <li
                            key={row.id}
                            aria-posinset={
                                compact ? start + offset + 1 : undefined
                            }
                            aria-setsize={
                                compact ? story.articles.length : undefined
                            }
                        >
                            {current ? (
                                <span aria-current="true">{title}</span>
                            ) : (
                                <button
                                    type="button"
                                    aria-description={
                                        row.isRead ? "Read" : "Unread"
                                    }
                                    data-read={row.isRead}
                                    onClick={(event) =>
                                        onOpen(row, event.detail === 0)
                                    }
                                >
                                    {title}
                                </button>
                            )}
                        </li>
                    );
                })}
            </ol>
        </nav>
    );
}
