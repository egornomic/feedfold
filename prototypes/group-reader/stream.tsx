import { useQueries } from "@tanstack/react-query";
import { List, Video } from "lucide-react";
import {
    use,
    useEffect,
    useEffectEvent,
    useLayoutEffect,
    useRef,
    useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { articleQuery } from "../../src/client/api/query";
import { useReaderPreferences } from "../../src/client/app/session-state";
import { ArticleActions } from "../../src/client/features/reader/article/article-action-bar";
import {
    EMPTY_ARTICLE_SUMMARY_STATE,
    EMPTY_ARTICLE_TRANSLATION_STATE,
} from "../../src/client/features/reader/article/article-ai-state";
import { ArticleDocument } from "../../src/client/features/reader/article/article-document";
import { ArticleHeader } from "../../src/client/features/reader/article/article-header";
import {
    ArticleContentSkeleton,
    InlineError,
} from "../../src/client/features/reader/reader-states";
import { type Group, GroupIndex, type PaneProps } from "./group";
import { Preview } from "./workspace";

const wide = window.matchMedia("(min-width: 1021px)");
function watchWidth(listener: () => void) {
    wide.addEventListener("change", listener);
    return () => wide.removeEventListener("change", listener);
}

function Contents({
    group,
    onCurrent,
}: {
    group: Group;
    onCurrent: () => void;
}) {
    const desktop = useSyncExternalStore(watchWidth, () => wide.matches);
    const hidden = useReaderPreferences(
        (state) => state.desktopSidebarCollapsed,
    );
    const sidebar = desktop && !hidden && document.querySelector(".sidebar");
    const contents = (
        <GroupIndex group={group} numbered onCurrent={onCurrent} />
    );
    return sidebar ? createPortal(contents, sidebar) : contents;
}

export function Stream({ group, ...props }: PaneProps & { group: Group }) {
    const { view, focusHeading, onFocusHeading } = props;
    const { story, index } = group;
    const preview = use(Preview);
    const scroller = useRef<HTMLDivElement>(null);
    const selectedByScroll = useRef<number | null>(null);
    const details = useQueries({
        queries: story.articles.map((row) => articleQuery(row.id)),
    });
    const waiting = details.some((result) => result.isPending);

    const goToSection = () => {
        const pane = scroller.current;
        const section = pane?.children[index];
        if (pane && section instanceof HTMLElement) {
            pane.scrollTop = section.offsetTop;
        }
    };
    const id = view.article.id;
    useLayoutEffect(() => {
        if (focusHeading === id && !waiting) {
            document
                .getElementById(`article-${id}-title`)
                ?.focus({ preventScroll: true });
            onFocusHeading();
        }
    }, [id, focusHeading, onFocusHeading, waiting]);

    useLayoutEffect(() => {
        const pane = scroller.current;
        const section = pane?.children[index];
        if (waiting || !pane || !(section instanceof HTMLElement)) {
            return;
        }
        // A scroll changes the toolbar and selection without snapping the text.
        if (selectedByScroll.current === id) {
            selectedByScroll.current = null;
            return;
        }
        // An image in an earlier article can change the section's position.
        // Follow the heading until the reader scrolls away from it.
        let top = pane.scrollTop;
        const anchor = () => {
            pane.scrollTop = section.offsetTop;
            top = pane.scrollTop;
        };
        anchor();
        const resize = new ResizeObserver(anchor);
        for (const before of Array.from(pane.children).slice(0, index)) {
            resize.observe(before);
        }
        const release = () => {
            if (pane.scrollTop !== top) {
                resize.disconnect();
            }
        };
        pane.addEventListener("scroll", release);
        return () => {
            resize.disconnect();
            pane.removeEventListener("scroll", release);
        };
    }, [id, waiting, index]);

    const followText = useEffectEvent(() => {
        const pane = scroller.current;
        if (!pane) {
            return;
        }
        const edge = pane.scrollTop + Math.min(96, pane.clientHeight / 4);
        const current = Array.from(pane.children).findLastIndex(
            (node) => node instanceof HTMLElement && node.offsetTop <= edge,
        );
        const article = story.articles[current];
        if (article && current !== index) {
            selectedByScroll.current = article.id;
            preview?.open(article);
        }
    });
    useEffect(() => {
        const pane = scroller.current;
        if (!pane || waiting) {
            return;
        }
        let timer: number;
        const settle = () => {
            window.clearTimeout(timer);
            timer = window.setTimeout(followText, 150);
        };
        pane.addEventListener("scroll", settle);
        return () => {
            window.clearTimeout(timer);
            pane.removeEventListener("scroll", settle);
        };
    }, [waiting]);

    return (
        <div className="reader-pane group-stream">
            <div className="reader-action-bar">
                <div className="reader-action-row">
                    <button
                        className="reader-back-button"
                        type="button"
                        aria-label="Back to articles"
                        data-tooltip="Back to articles"
                        onClick={(event) => props.onBack(event.detail === 0)}
                    >
                        <List size={16} aria-hidden="true" />
                    </button>
                    <span
                        className="reader-action-divider"
                        aria-hidden="true"
                    />
                    <ArticleActions
                        {...props}
                        {...view}
                        navigationPending={false}
                    />
                </div>
            </div>
            <Contents group={group} onCurrent={goToSection} />
            <div
                className="article-swipe-layer is-active stream-text"
                ref={scroller}
            >
                {waiting ? (
                    <ArticleContentSkeleton />
                ) : (
                    story.articles.map((row, i) => {
                        const active = i === index;
                        const detail = details[i];
                        const article = active
                            ? view.article
                            : (detail?.data ?? row);
                        const page = active
                            ? view
                            : {
                                  ...view,
                                  article,
                                  contentLoaded: !!detail?.data,
                                  fullContentVisible: false,
                                  summaryState: EMPTY_ARTICLE_SUMMARY_STATE,
                                  translationState:
                                      EMPTY_ARTICLE_TRANSLATION_STATE,
                              };
                        const titleId = `article-${article.id}-title`;
                        return (
                            <article
                                key={row.id}
                                className="stream-entry"
                                aria-labelledby={titleId}
                                aria-current={active || undefined}
                            >
                                <button
                                    type="button"
                                    className="stream-section"
                                    aria-label={`Go to article ${i + 1}, ${article.title}`}
                                    onClick={() =>
                                        active
                                            ? goToSection()
                                            : preview?.open(row)
                                    }
                                >
                                    <span>{i + 1}</span>
                                </button>
                                {article.media && !active ? (
                                    <div className="article-document">
                                        <ArticleHeader
                                            article={article}
                                            onFeedAction={props.onFeedAction}
                                            id={titleId}
                                        />
                                        <button
                                            type="button"
                                            className={`article-media-player ${article.media.type} stream-poster`}
                                            aria-label={`Select video ${article.title}`}
                                            onClick={() => preview?.open(row)}
                                        >
                                            <img
                                                src={
                                                    article.media
                                                        .thumbnailUrl ??
                                                    undefined
                                                }
                                                alt=""
                                                loading="lazy"
                                                referrerPolicy="no-referrer"
                                            />
                                            <span>
                                                <Video
                                                    aria-hidden="true"
                                                    size={16}
                                                />{" "}
                                                Select video
                                            </span>
                                        </button>
                                    </div>
                                ) : (
                                    // The stream owns one shared scroll position. Keep the
                                    // individual article's saved position untouched.
                                    <ArticleDocument
                                        {...props}
                                        article={article}
                                        view={page}
                                        active={false}
                                        contentPlaceholder={
                                            detail?.error ? (
                                                <InlineError
                                                    title="Could not load this article"
                                                    detail={
                                                        detail.error.message
                                                    }
                                                    retry={() =>
                                                        void detail.refetch()
                                                    }
                                                />
                                            ) : null
                                        }
                                    />
                                )}
                            </article>
                        );
                    })
                )}
            </div>
        </div>
    );
}
