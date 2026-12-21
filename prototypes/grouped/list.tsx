import { CheckCircle2, Circle, Star } from "lucide-react";
import { type ComponentProps, useLayoutEffect, useRef } from "react";
import type { SelectScope } from "../../src/client/app/route";
import {
    articleDate,
    articleLabel,
} from "../../src/client/features/reader/article/article-format";
import { ArticleList as Magazine } from "../../src/client/features/reader/views/article-list";
import type { Article } from "../../src/shared/types";
import { useGrouped } from "./mode";
import { useVariant } from "./picker";
import "./grouped.css";
import "./stack.css";
import "./index.css";
import "./grid.css";

type ListProps = ComponentProps<typeof Magazine>;
type Props = ListProps & { selectScope: SelectScope };

export function ArticleList({ selectScope, ...props }: Props) {
    const grouped = useGrouped();
    if (!grouped) {
        return <Magazine {...props} />;
    }
    return props.enabled ? (
        <Grouped {...props} selectScope={selectScope} />
    ) : null;
}

let returnPosition: { url: string; top: number } | undefined;

function Grouped(props: Props) {
    const { articles, selectScope, focusArticleId, onFocusArticle } = props;
    const { picker, revision, variant } = useVariant();
    const list = useRef<HTMLElement>(null);
    const groups = Map.groupBy(articles, (article) => article.feedId);

    useLayoutEffect(() => {
        if (list.current && returnPosition?.url === location.href) {
            list.current.scrollTop = returnPosition.top;
        }
        returnPosition = undefined;
    }, []);

    useLayoutEffect(() => {
        if (focusArticleId !== undefined) {
            list.current
                ?.querySelector<HTMLButtonElement>(
                    `[data-headline="${focusArticleId}"]`,
                )
                ?.focus();
            onFocusArticle();
        }
    }, [focusArticleId, onFocusArticle]);

    return (
        <>
            <section
                className="article-list grouped"
                ref={list}
                aria-label="Articles by feed"
            >
                <div className={`groups ${variant}`} key={revision}>
                    {Array.from(groups, ([id, items]) => {
                        const title = items[0]?.feedTitle;
                        return (
                            <section
                                className="feed-group"
                                key={id}
                                aria-label={title}
                            >
                                <h2>
                                    {id === null ? (
                                        title
                                    ) : (
                                        <button
                                            type="button"
                                            className="source-link"
                                            onClick={() =>
                                                selectScope(id, null, "all")
                                            }
                                        >
                                            <span
                                                className="source-mark"
                                                aria-hidden="true"
                                            >
                                                {title?.charAt(0).toUpperCase()}
                                            </span>
                                            <span>{title}</span>
                                        </button>
                                    )}
                                </h2>
                                <div className="headlines">
                                    {items.map((article) => (
                                        <Headline
                                            key={article.id}
                                            article={article}
                                            actions={props}
                                        />
                                    ))}
                                </div>
                            </section>
                        );
                    })}
                </div>
            </section>
            {picker}
        </>
    );
}

function Headline({
    article,
    actions,
}: {
    article: Article;
    actions: ListProps;
}) {
    const title = articleLabel(article);
    const date = article.publishedAt ?? article.discoveredAt;
    const readLabel = article.isRead ? "Mark as unread" : "Mark as read";
    const ReadIcon = article.isRead ? CheckCircle2 : Circle;
    return (
        <div className="headline" data-read={article.isRead}>
            <button
                type="button"
                className="headline-open"
                data-headline={article.id}
                onClick={(event) => {
                    returnPosition = {
                        url: location.href,
                        top:
                            event.currentTarget.closest(".grouped")
                                ?.scrollTop ?? 0,
                    };
                    actions.onOpen(article, event.detail === 0);
                }}
            >
                <span>{title}</span>
                <time dateTime={date} title={new Date(date).toLocaleString()}>
                    {articleDate(article)}
                </time>
            </button>
            <div className="headline-actions">
                <button
                    type="button"
                    className="list-read-button"
                    aria-label={`Mark ${title} as ${article.isRead ? "unread" : "read"}`}
                    title={readLabel}
                    onClick={() => actions.onToggleRead(article)}
                >
                    <ReadIcon aria-hidden="true" size={15} />
                </button>
                <button
                    type="button"
                    className={`list-save-button${article.isSaved ? " is-saved" : ""}`}
                    aria-label={
                        article.isSaved
                            ? `Remove ${title} from Saved`
                            : `Save ${title}`
                    }
                    aria-pressed={article.isSaved}
                    title={article.isSaved ? "Remove from Saved" : "Save"}
                    onClick={() => actions.onToggleSave(article)}
                >
                    <Star
                        aria-hidden="true"
                        size={15}
                        fill={article.isSaved ? "currentColor" : "none"}
                    />
                </button>
            </div>
        </div>
    );
}
