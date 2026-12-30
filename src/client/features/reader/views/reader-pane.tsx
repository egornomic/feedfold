import { List } from "lucide-react";
import { motion } from "motion/react";
import { type ComponentProps, useLayoutEffect } from "react";
import type { Article } from "../../../../shared/types";
import { useDelayedPending } from "../../../ui/loading";
import { ArticleActions } from "../article/article-action-bar";
import { ArticleDocument, type ArticleView } from "../article/article-document";
import { ArticleGroup } from "../article/article-group";
import { useArticleGestures } from "../interaction/article-gestures";
import {
    type ArticleNavigation,
    useArticleTransition,
} from "../interaction/article-transition";
import { ArticleContentSkeleton, InlineError } from "../reader-states";

type ReaderProps = ArticleNavigation &
    Omit<
        ComponentProps<typeof ArticleActions>,
        keyof ArticleView | "navigationPending" | "onNext" | "onPrevious"
    > &
    Pick<
        ComponentProps<typeof ArticleDocument>,
        | "showYouTubeDescriptions"
        | "onFeedAction"
        | "onRegenerateSummary"
        | "onOpenAiSettings"
        | "onFilterSelection"
    > &
    Pick<
        ComponentProps<typeof ArticleGroup>,
        "onOpen" | "onAdvance" | "hasNext" | "singleKeyShortcuts"
    > & {
        view: ArticleView;
        previousArticle: Article | undefined;
        nextArticle: Article | undefined;
        focusHeading: number | undefined;
        onFocusHeading: () => void;
        onRetryContent: () => void;
        onBack: (keyboard: boolean) => void;
    };

export function ReaderPane(props: ReaderProps) {
    const {
        view,
        previousArticle,
        nextArticle,
        focusHeading,
        onFocusHeading,
        onBack,
        onToggleFullContent,
    } = props;
    const { article, contentLoaded, contentError } = view;
    // A group or a prepared player is usable while the body loads. Show
    // the next group's titles as soon as its skip action becomes available.
    const waiting = !contentLoaded && !contentError;
    const loading = useDelayedPending(waiting, article.id);
    const transition = useArticleTransition(
        view,
        props,
        waiting && !loading && !article.media && !view.story,
    );
    const { activeView: active, stage, slides } = transition;
    const pull =
        !active.fullContentVisible &&
        active.article.url &&
        !active.article.media
            ? () => onToggleFullContent(active.article)
            : undefined;
    const gestures = useArticleGestures(
        transition,
        props.canPrevious,
        props.canNext,
        pull,
    );
    useLayoutEffect(() => {
        if (focusHeading === undefined || active.article.id !== focusHeading) {
            return;
        }
        const header = stage.current?.querySelector<HTMLElement>(
            ".article-swipe-layer.is-active .article-header",
        );
        const heading = header?.querySelector("h2") ?? header;
        if (heading) {
            heading.focus({ preventScroll: true });
            onFocusHeading();
        }
    }, [active.article.id, focusHeading, onFocusHeading, stage]);

    // React must never move a prepared iframe in the DOM. Keep siblings
    // in stable ID order as the active page and its neighbours change.
    const pages: { article: Article; slide?: (typeof slides)[number] }[] =
        slides.map((slide, index) => ({
            article: index === 0 ? active.article : slide.view.article,
            slide,
        }));
    for (const neighbor of [previousArticle, article, nextArticle]) {
        if (
            neighbor?.media &&
            !pages.some((page) => page.article.id === neighbor.id)
        ) {
            pages.push({ article: neighbor });
        }
    }
    pages.sort((a, b) => a.article.id - b.article.id);

    return (
        <motion.article
            className="reader-pane"
            aria-labelledby={`article-${active.article.id}-title`}
            {...gestures}
        >
            <div className="reader-action-bar">
                <div className="reader-action-row">
                    <button
                        data-management-focus-fallback
                        className="reader-back-button"
                        type="button"
                        aria-label="Back to articles"
                        data-tooltip="Back to articles"
                        onClick={(event) => onBack(event.detail === 0)}
                    >
                        <List aria-hidden="true" size={16} />
                    </button>
                    <span
                        className="reader-action-divider"
                        aria-hidden="true"
                    />
                    <ArticleActions
                        {...props}
                        {...active}
                        navigationPending={
                            transition.pending ||
                            active.article.id !== article.id
                        }
                    />
                </div>
            </div>

            <div className="article-swipe-stage" ref={stage}>
                {pages.map(({ article, slide }) => {
                    const selected = article.id === active.article.id;
                    const page = selected ? active : slide?.view;
                    return (
                        <motion.div
                            key={article.id}
                            className={
                                selected
                                    ? "article-swipe-layer is-active"
                                    : slide
                                      ? "article-swipe-layer is-outgoing"
                                      : "article-preload"
                            }
                            style={
                                slide
                                    ? {
                                          x: slide.x,
                                          opacity: slide.opacity,
                                          zIndex: selected ? 1 : 0,
                                      }
                                    : {}
                            }
                            aria-hidden={!selected || undefined}
                            inert={!selected}
                        >
                            <ArticleDocument
                                {...props}
                                article={article}
                                view={page}
                                active={selected}
                                groupNavigation={
                                    page?.story && (
                                        <ArticleGroup
                                            {...props}
                                            story={page.story}
                                            article={article}
                                        />
                                    )
                                }
                                contentPlaceholder={
                                    page?.contentLoaded ? undefined : page?.contentError ? (
                                        <InlineError
                                            title="Could not load the article"
                                            detail={page.contentError}
                                            retry={props.onRetryContent}
                                        />
                                    ) : (
                                        loading && <ArticleContentSkeleton />
                                    )
                                }
                            />
                        </motion.div>
                    );
                })}
            </div>
        </motion.article>
    );
}
