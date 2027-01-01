import { AlertTriangle, FileText, LoaderCircle, RefreshCw } from "lucide-react";
import { telegramPostIdentity } from "../../../../shared/telegram";
import type { Article } from "../../../../shared/types";
import {
    withXVideoPlaceholder,
    xVideoPlaceholderId,
    xVideoPostIds,
} from "../../../../shared/x";
import type { ArticleTranslationViewState } from "./article-ai-state";
import {
    articleContentView,
    shouldShowArticleDescription,
} from "./article-content";
import { ArticleHtml, HiddenPassage } from "./article-html";
import { TelegramPostMedia, XPostVideo } from "./article-media";

import { LinkifiedText } from "./linkified-text";

export function ArticleBody({
    article,
    filteredHtml,
    fullContentVisible,
    translationState,
    showYouTubeDescriptions,
    onToggleFullContent,
}: {
    article: Article;
    filteredHtml: string | undefined;
    fullContentVisible: boolean;
    translationState: ArticleTranslationViewState;
    showYouTubeDescriptions: boolean;
    onToggleFullContent: (article: Article) => void;
}) {
    const translation = shouldShowArticleDescription(
        article,
        showYouTubeDescriptions,
    )
        ? translationState.translation
        : null;
    const translationVisible =
        translationState.kind === "translated" && translation !== null;
    const contentView = articleContentView(article, fullContentVisible);
    const inlineXVideos = contentView !== "full" && !translationVisible;
    const feedHtml =
        contentView === "full" || filteredHtml === undefined
            ? article.feedContentHtml || null
            : filteredHtml;
    const videoPostIds = xVideoPostIds(article.url, feedHtml);
    const feedText = (
        <FeedArticleText
            article={article}
            feedHtml={feedHtml}
            showYouTubeDescriptions={showYouTubeDescriptions}
        />
    );
    let original = feedText;
    if (contentView === "full" && article.contentHtml) {
        original = (
            <ArticleHtml sanitizedHtml={filteredHtml ?? article.contentHtml} />
        );
    } else if (contentView === "loading") {
        original = (
            <>
                <div
                    className="article-extraction-state with-inline-icon extraction-loading"
                    role="status"
                >
                    <LoaderCircle
                        className="spin"
                        aria-hidden="true"
                        size={18}
                    />
                    <div>
                        <strong>Loading the full article</strong>
                        <p>
                            You can keep reading the feed text while feedfold
                            loads the source page.
                        </p>
                    </div>
                </div>
                {feedText}
            </>
        );
    } else if (contentView === "failed") {
        original = (
            <>
                <div
                    className="article-extraction-state with-inline-icon extraction-failed"
                    role="note"
                >
                    <AlertTriangle aria-hidden="true" size={18} />
                    <div>
                        <strong>Could not load the full article</strong>
                        <p>
                            {article.extractionError ??
                                "The source page did not contain readable article text."}
                        </p>
                        <button
                            className="secondary-button"
                            type="button"
                            onClick={() => onToggleFullContent(article)}
                        >
                            <RefreshCw aria-hidden="true" size={15} />
                            Try again
                        </button>
                    </div>
                </div>
                {feedText}
            </>
        );
    }

    return (
        <>
            <div
                className="article-content-stage"
                data-translation-ready={translation !== null}
                data-translation-visible={translationVisible}
            >
                <div
                    className="article-content-layer is-original"
                    data-state={translationVisible ? "inactive" : "active"}
                    aria-hidden={translationVisible}
                    inert={translationVisible}
                >
                    {original}
                </div>
                {translation ? (
                    <div
                        className="article-content-layer is-translation"
                        data-state={translationVisible ? "active" : "inactive"}
                        aria-hidden={!translationVisible}
                        inert={!translationVisible}
                    >
                        <ArticleHtml
                            className="article-content article-translation"
                            sanitizedHtml={translation.html}
                        />
                    </div>
                ) : null}
            </div>
            {telegramPostIdentity(article.url) ? (
                <TelegramPostMedia article={article} />
            ) : null}
            {videoPostIds.map((postId) => (
                <XPostVideo
                    key={postId}
                    article={article}
                    postId={postId}
                    targetId={
                        inlineXVideos
                            ? xVideoPlaceholderId(article.id, postId)
                            : null
                    }
                />
            ))}
        </>
    );
}

function FeedArticleText({
    article,
    feedHtml,
    showYouTubeDescriptions,
}: {
    article: Article;
    feedHtml: string | null;
    showYouTubeDescriptions: boolean;
}) {
    if (!shouldShowArticleDescription(article, showYouTubeDescriptions)) {
        return null;
    }
    if (feedHtml) {
        const html = xVideoPostIds(article.url, feedHtml).reduce(
            (html, postId) => withXVideoPlaceholder(html, postId, article.id),
            feedHtml,
        );
        return <ArticleHtml sanitizedHtml={html} />;
    }
    const summary = (
        <p dir="auto">
            <LinkifiedText text={article.summary} />
        </p>
    );
    return article.summary ? (
        <div className="article-content">
            {feedHtml === "" ? (
                <HiddenPassage unit="paragraph" count={1}>
                    <div className="article-original-passage">{summary}</div>
                </HiddenPassage>
            ) : (
                summary
            )}
        </div>
    ) : (
        <div className="article-extraction-state with-inline-icon">
            <FileText aria-hidden="true" size={18} />
            <p>
                This feed did not provide article text. Open the source to read
                it.
            </p>
        </div>
    );
}
