import {
    ArrowRight,
    ArrowRightToLine,
    Check,
    ChevronRight,
    Layers,
    List,
} from "lucide-react";
import {
    type ComponentProps,
    createContext,
    use,
    useLayoutEffect,
    useRef,
} from "react";
import {
    articleLabel,
    type StoryGroup,
} from "../../src/client/features/reader/article/article-format";
import type { ReaderPane } from "../../src/client/features/reader/views/reader-pane";
import type { Article } from "../../src/shared/types";
import { Preview } from "./workspace";

export type PaneProps = ComponentProps<typeof ReaderPane>;

export interface Group {
    story: StoryGroup;
    index: number;
    skip: () => void;
    next: () => Promise<boolean>;
    last: boolean;
}

export const CurrentGroup = createContext<Group | null>(null);

export function GroupPosition({ story, index }: Group) {
    const [count, ...description] = story.label.split(" ");
    return (
        <span className="group-position" aria-live="polite" aria-atomic="true">
            <Layers size={16} aria-hidden="true" />
            <span>
                {index + 1} of {count}
                <span className="group-unit"> {description.join(" ")}</span>
            </span>
        </span>
    );
}

export function Skip({ story, index, skip, next, last }: Group) {
    const left = story.articles.length - index - 1;
    const type = story.label.split(" ").at(-1) ?? "articles";
    const unit = left === 1 ? type.slice(0, -1) : type;
    const Icon = left ? ArrowRightToLine : last ? List : ArrowRight;
    const action = last ? "Back to feed" : "Next article";
    return (
        <button
            type="button"
            className="group-skip"
            onClick={left ? skip : () => void next()}
            aria-keyshortcuts={left ? "Shift+J" : "J"}
            title={left ? "Unopened items stay unread" : action}
        >
            <Icon size={16} aria-hidden="true" />
            <span>
                {left ? (
                    <>
                        Skip {left}
                        <span className="group-unit"> {unit}</span>
                    </>
                ) : (
                    action
                )}
            </span>
            <kbd>{left ? "⇧ J" : "J"}</kbd>
        </button>
    );
}

function headline(article: Article, story: StoryGroup) {
    return story.suffix
        ? article.title.slice(0, -story.suffix.length)
        : articleLabel(article);
}

export function TitleList({
    story,
    index,
    remaining = false,
    numbered = false,
    onCurrent,
}: Group & {
    remaining?: boolean;
    numbered?: boolean;
    onCurrent?: () => void;
}) {
    const preview = use(Preview);
    const list = useRef<HTMLOListElement>(null);
    useLayoutEffect(() => {
        const container = list.current;
        if (!container || remaining) {
            return;
        }
        const row = container.children[index];
        const edges = () => {
            const before = container.scrollTop > 1;
            const after =
                container.scrollHeight -
                    container.clientHeight -
                    container.scrollTop >
                1;
            container.dataset.edge =
                before && after
                    ? "both"
                    : before
                      ? "before"
                      : after
                        ? "after"
                        : "";
        };
        if (row) {
            const rect = row.getBoundingClientRect();
            const bounds = container.getBoundingClientRect();
            if (rect.bottom > bounds.bottom || rect.top < bounds.top) {
                container.scrollTop +=
                    rect.top - bounds.top - (bounds.height - rect.height) / 2;
            }
        }
        const resize = new ResizeObserver(edges);
        resize.observe(container);
        container.addEventListener("scroll", edges);
        return () => {
            resize.disconnect();
            container.removeEventListener("scroll", edges);
        };
    }, [index, remaining]);

    return (
        <ol
            className="group-titles"
            ref={list}
            data-series={!!story.suffix}
            data-source={!!story.source}
        >
            {story.articles.map((article, i) => {
                if (remaining && i <= index) {
                    return null;
                }
                const current = i === index;
                return (
                    <li key={article.id}>
                        <button
                            type="button"
                            className="group-title"
                            aria-current={current || undefined}
                            data-read={article.isRead}
                            onClick={() =>
                                current ? onCurrent?.() : preview?.open(article)
                            }
                        >
                            <span
                                className="group-step"
                                aria-hidden={!numbered}
                            >
                                {numbered ? (
                                    i + 1
                                ) : current ? (
                                    <ChevronRight size={16} />
                                ) : article.isRead ? (
                                    <Check size={13} />
                                ) : (
                                    <span className="group-dot" />
                                )}
                            </span>
                            {!story.source && (
                                <bdi className="group-feed">
                                    {article.feedTitle}
                                </bdi>
                            )}
                            <bdi className="group-headline">
                                {headline(article, story)}
                                <span className="sr-only">
                                    {story.suffix} (
                                    {article.isRead ? "Read" : "Unread"})
                                </span>
                            </bdi>
                        </button>
                    </li>
                );
            })}
        </ol>
    );
}

export function GroupIndex({
    group,
    numbered = false,
    onCurrent,
}: {
    group: Group;
    numbered?: boolean;
    onCurrent: () => void;
}) {
    const { suffix } = group.story;
    return (
        <nav
            aria-label="In this group"
            className={numbered ? "stream-contents" : "outline-index"}
        >
            <GroupPosition {...group} />
            {suffix && <bdi className="outline-event">{suffix.slice(3)}</bdi>}
            <TitleList {...group} numbered={numbered} onCurrent={onCurrent} />
            <Skip {...group} />
        </nav>
    );
}
