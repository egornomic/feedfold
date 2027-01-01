import { ArrowDown, List } from "lucide-react";
import { motion, useTransform } from "motion/react";
import { useLayoutEffect } from "react";
import type { AppSettings, Article } from "../../../../shared/types";
import { useDelayedPending } from "../../../ui/loading";
import type { AnimationOrigin } from "../../../ui/motion";
import { MINIMUM_SWIPE_DISTANCE } from "../../../ui/swipe";
import { ArticleActionBar } from "../article/article-action-bar";
import { articleText } from "../article/article-content";
import { ArticleDocument } from "../article/article-document";
import { ArticleGroup } from "../article/article-group";
import type { ArticleActions } from "../article-actions";
import type { ArticleEnrichmentController } from "../article-enrichment";
import type { ArticleQueueController } from "../article-queue";
import { useArticleGestures } from "../interaction/article-gestures";
import {
    type ArticleView,
    useArticleTransition,
} from "../interaction/article-transition";
import type { ReaderNavigation } from "../navigation";
import { ArticleContentSkeleton, InlineError } from "../reader-states";

export function ReaderPane({
    article,
    queue,
    actions,
    enrichment,
    settings,
    route,
}: {
    article: Article;
    queue: ArticleQueueController;
    actions: ArticleActions;
    enrichment: ArticleEnrichmentController;
    settings: AppSettings;
    route: ReaderNavigation;
}) {
    const { articles, activeArticleIndex, contentLoaded, contentError } = queue;
    const previousArticle = articles[activeArticleIndex - 1];
    const nextArticle = articles[activeArticleIndex + 1];
    const view: ArticleView = {
        article,
        story: queue.activeStory,
        contentLoaded,
        contentError,
        text: articleText(article, enrichment.showFullContent),
        summaryState: enrichment.summaryState,
        translationState: enrichment.translationState,
    };
    const { keyboardFocus, clearKeyboardFocus } = actions;
    const focusHeading =
        !route.pending &&
        keyboardFocus?.kind === "article" &&
        keyboardFocus.articleId === route.routedArticleId
            ? keyboardFocus.articleId
            : undefined;
    // A group or a prepared player is usable while the body loads. Show
    // the next group's titles as soon as its skip action becomes available.
    const waiting = !contentLoaded && !contentError;
    const loading = useDelayedPending(waiting, article.id);
    const transition = useArticleTransition(
        view,
        {
            canPrevious: activeArticleIndex > 0,
            canNext: queue.queueReady && !queue.loading && !queue.loadingMore,
            moveArticle: actions.moveArticle,
        },
        waiting && !loading && !article.media && !view.story,
    );
    const { activeView: active, stage, slides, reduced } = transition;
    const navigationReady =
        !transition.pending && active.article.id === article.id;
    const pull =
        active.text.fullContent === "available" ||
        active.text.fullContent === "cached"
            ? () => void enrichment.toggleFullContent(active.article)
            : undefined;
    const { pullY, pullState, ...gestures } = useArticleGestures(
        transition,
        pull,
    );
    const pullReady = pullState === "ready";
    const hintY = useTransform(pullY, (distance) => distance / 2);
    const hintOpacity = useTransform(
        pullY,
        [0, MINIMUM_SWIPE_DISTANCE / 2],
        [0, 1],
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
            clearKeyboardFocus();
        }
    }, [active.article.id, focusHeading, clearKeyboardFocus, stage]);

    function filterSelectedText(
        article: Article,
        text: string,
        origin: AnimationOrigin,
    ) {
        const pattern = text.replace(/\s+/g, " ").trim();
        if (pattern) {
            route.openRulesFromArticle({
                article,
                origin,
                pattern,
                articleIndex: Math.max(
                    0,
                    queue.articles.findIndex((item) => item.id === article.id),
                ),
                returnRoute: route.readerRoute,
            });
        }
    }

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
                        onClick={(event) =>
                            actions.returnToQueue(event.detail === 0)
                        }
                    >
                        <List aria-hidden="true" size={16} />
                    </button>
                    <span
                        className="reader-action-divider"
                        aria-hidden="true"
                    />
                    <ArticleActionBar
                        view={active}
                        settings={settings}
                        actions={actions}
                        enrichment={enrichment}
                        canPrevious={transition.canPrevious && navigationReady}
                        canNext={transition.canNext && navigationReady}
                    />
                </div>
            </div>

            <div className="article-swipe-stage" ref={stage}>
                <motion.div
                    className="article-pull"
                    aria-hidden="true"
                    data-ready={pullReady}
                    style={{
                        y: reduced ? 0 : hintY,
                        opacity: hintOpacity,
                    }}
                >
                    <ArrowDown size={16} />
                    {pullReady
                        ? "Release for full article"
                        : "Pull for full article"}
                </motion.div>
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
                                          y: selected && !reduced ? pullY : 0,
                                          opacity: slide.opacity,
                                          zIndex: selected ? 1 : 0,
                                      }
                                    : {}
                            }
                            data-pull={
                                selected && (pull || pullState !== "idle")
                                    ? pullState
                                    : undefined
                            }
                            aria-hidden={!selected || undefined}
                            inert={!selected}
                        >
                            <ArticleDocument
                                settings={settings}
                                onToggleFullContent={
                                    enrichment.toggleFullContent
                                }
                                onRegenerateSummary={
                                    enrichment.regenerateArticleSummary
                                }
                                onOpenAiSettings={() =>
                                    route.navigate({
                                        kind: "settings",
                                        category: "ai",
                                    })
                                }
                                onFilterSelection={filterSelectedText}
                                article={article}
                                view={page}
                                active={selected}
                                groupNavigation={
                                    page?.story && (
                                        <ArticleGroup
                                            onOpen={actions.openArticle}
                                            onAdvance={actions.moveArticle}
                                            hasNext={
                                                !!nextArticle ||
                                                !!queue.nextCursor
                                            }
                                            singleKeyShortcuts={
                                                settings.singleKeyShortcuts
                                            }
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
                                            retry={queue.retryRoutedArticle}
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
