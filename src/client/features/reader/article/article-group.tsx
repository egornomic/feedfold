import {
    ArrowRight,
    ArrowRightToLine,
    Check,
    ChevronRight,
    Layers,
    List,
} from "lucide-react";
import type { Article } from "../../../../shared/types";
import { articleLabel, type StoryGroup, storyLabel } from "./article-format";
import { articleImageUrl } from "./article-image-url";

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
    nextArticle,
    singleKeyShortcuts,
    onOpen,
    onSkipGroup,
    onNext,
}: {
    story: StoryGroup;
    article: Article;
    nextArticle: Article | undefined;
    singleKeyShortcuts: boolean;
    onOpen: (article: Article, keyboard: boolean) => void;
    onSkipGroup: () => void;
    onNext: () => void;
}) {
    const position =
        story.articles.findIndex((row) => row.id === article.id) + 1;
    const remaining = story.articles.length - position;
    const post = story.kind === "post";
    const Icon = remaining ? ArrowRightToLine : nextArticle ? ArrowRight : List;
    const action = remaining ? (
        <span>
            Skip {remaining}
            <span className="story-unit">
                {" "}
                {story.kind}
                {remaining === 1 ? "" : "s"}
            </span>
        </span>
    ) : nextArticle ? (
        "Next article"
    ) : (
        "Back to feed"
    );
    const shortcut = remaining ? "Shift+J" : "J";

    return (
        <nav className="article-group" aria-label="In this group">
            <div className="story-bar">
                <span aria-live="polite" aria-atomic="true">
                    <Layers aria-hidden="true" size={16} />
                    {position} of {storyLabel(story)}
                </span>
                <button
                    type="button"
                    aria-keyshortcuts={
                        singleKeyShortcuts ? shortcut : undefined
                    }
                    title={remaining ? "Mark skipped items as read" : undefined}
                    onClick={remaining ? onSkipGroup : onNext}
                >
                    <Icon aria-hidden="true" size={16} />
                    {action}
                    {singleKeyShortcuts && <kbd>{remaining ? "⇧ J" : "J"}</kbd>}
                </button>
            </div>
            <ol data-article-swipe-surface>
                {story.articles.map((row) => {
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
                        <li key={row.id}>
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
