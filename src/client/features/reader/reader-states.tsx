import {
    AlertTriangle,
    CheckCheck,
    EyeOff,
    Inbox,
    Plus,
    RefreshCw,
    Rss,
    SearchX,
    Star,
} from "lucide-react";
import type { ReaderRoute } from "../../../shared/app-routes";
import type { ArticleState, ReadingMode } from "../../../shared/types";
import { BrandLogo } from "../../ui/brand";

export function StartupError({
    message,
    retry,
}: {
    message: string;
    retry: () => void;
}) {
    return (
        <main className="startup-state">
            <BrandLogo className="startup-logo" />
            <h1>feedfold is unavailable</h1>
            <p>{message}</p>
            <button className="primary-button" type="button" onClick={retry}>
                <RefreshCw aria-hidden="true" size={16} />
                Try again
            </button>
        </main>
    );
}

export function ArticleContentSkeleton() {
    return (
        <div
            className="article-content skeleton-block"
            role="status"
            aria-label="Loading article"
            aria-busy="true"
        />
    );
}

function ArticleDocumentSkeleton() {
    return (
        <div className="article-document" aria-hidden="true">
            <div className="article-header">
                <div className="skeleton-title skeleton-line wide" />
                <div className="article-source-row skeleton-line short" />
            </div>
            <ArticleContentSkeleton />
        </div>
    );
}

export function ArticleListSkeleton({ mode }: { mode: ReadingMode }) {
    if (mode === "expanded") {
        return (
            <div
                className="expanded-stream skeleton-stream"
                role="status"
                aria-busy="true"
                aria-label="Loading articles"
            >
                {[0, 1, 2].map((key) => (
                    <div
                        className="expanded-article skeleton-expanded"
                        key={key}
                    >
                        <div className="expanded-actions" aria-hidden="true">
                            <div className="article-actions">
                                <div className="skeleton-line short" />
                            </div>
                        </div>
                        <ArticleDocumentSkeleton />
                    </div>
                ))}
            </div>
        );
    }
    return (
        <>
            <div
                className="article-list skeleton-list"
                role="status"
                aria-busy="true"
                aria-label="Loading articles"
            >
                <ol aria-hidden="true">
                    {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((key) =>
                        mode === "grouped" ? (
                            <li key={key}>
                                <div className="group-heading">
                                    <span className="skeleton-line short" />
                                </div>
                                {[0, 1].map((row) => (
                                    <div
                                        className="article-list-item"
                                        key={row}
                                    >
                                        <div className="article-card-content">
                                            <div className="article-list-title skeleton-line wide" />
                                        </div>
                                    </div>
                                ))}
                            </li>
                        ) : (
                            <li className="article-list-item" key={key}>
                                <div className="article-card-content">
                                    <div className="article-card-image" />
                                    <div className="article-list-copy">
                                        <div className="article-list-title skeleton-line wide" />
                                        <div className="article-list-meta skeleton-line short" />
                                        <div className="article-list-summary-text skeleton-line" />
                                    </div>
                                </div>
                            </li>
                        ),
                    )}
                </ol>
            </div>
            <div
                className="reader-pane"
                role="status"
                aria-label="Loading article"
                aria-busy="true"
            >
                <div className="reader-action-bar" aria-hidden="true">
                    <div className="reader-action-row">
                        <div className="skeleton-line short" />
                    </div>
                </div>
                <ArticleDocumentSkeleton />
            </div>
        </>
    );
}

export function InlineError({
    title,
    detail,
    retry,
}: {
    title: string;
    detail: string;
    retry: () => void;
}) {
    return (
        <section className="inline-state error-state" role="alert">
            <AlertTriangle aria-hidden="true" size={22} />
            <h2>{title}</h2>
            <p>{detail}</p>
            <button className="secondary-button" type="button" onClick={retry}>
                <RefreshCw aria-hidden="true" size={16} />
                Try again
            </button>
        </section>
    );
}

export function EmptyArticles({
    hasFeeds,
    scope,
    search,
    state,
    onAddFeed,
    onShowSaved,
    onShowAll,
    onManageFeeds,
    onClearSearch,
}: {
    hasFeeds: boolean;
    scope: ReaderRoute["scope"];
    search: string;
    state: ArticleState;
    onAddFeed: () => void;
    onShowSaved: () => void;
    onShowAll: () => void;
    onManageFeeds: () => void;
    onClearSearch: () => void;
}) {
    if (state === "hidden" && !search) {
        return (
            <section className="inline-state empty-state">
                <EyeOff aria-hidden="true" size={40} strokeWidth={1.7} />
                <h2>No hidden articles</h2>
                <p>
                    {scope === "feed"
                        ? "Your rules haven’t hidden any articles in this feed."
                        : "Articles that your rules hide will appear here."}
                </p>
            </section>
        );
    }
    if (!hasFeeds) {
        return (
            <section className="inline-state empty-state">
                <Rss aria-hidden="true" size={40} strokeWidth={1.7} />
                <h2>Add your first feed</h2>
                <p>
                    Enter a website or feed URL, or import subscriptions from an
                    OPML file.
                </p>
                <button
                    className="primary-button"
                    type="button"
                    onClick={onAddFeed}
                >
                    Add a feed
                </button>
            </section>
        );
    }
    if (search) {
        return (
            <section className="inline-state empty-state">
                <SearchX aria-hidden="true" size={40} strokeWidth={1.7} />
                <h2>No articles match “{search}”</h2>
                <p>
                    Use a shorter phrase, or clear the search to show this queue
                    again.
                </p>
                <button
                    className="secondary-button"
                    type="button"
                    onClick={onClearSearch}
                >
                    Clear search
                </button>
            </section>
        );
    }
    if (state === "unread") {
        return (
            <section className="inline-state empty-state">
                <CheckCheck aria-hidden="true" size={40} strokeWidth={1.7} />
                <h2>No unread articles</h2>
                <p>New articles will appear after the next refresh.</p>
                <div className="empty-state-actions">
                    <button
                        className="primary-button"
                        type="button"
                        onClick={onShowSaved}
                    >
                        <Star aria-hidden="true" size={16} />
                        Read Saved
                    </button>
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={onAddFeed}
                    >
                        <Plus aria-hidden="true" size={16} />
                        Add more feeds
                    </button>
                </div>
            </section>
        );
    }
    const isAllArticles = state === "all";
    const showManageFeeds = isAllArticles && scope === "all";
    const label = showManageFeeds
        ? "Manage feeds"
        : isAllArticles
          ? "Show articles from all feeds"
          : "Show all articles";
    return (
        <section className="inline-state empty-state">
            <Inbox aria-hidden="true" size={40} strokeWidth={1.7} />
            <h2>No articles in this view</h2>
            <p>
                {showManageFeeds
                    ? "Check your subscriptions or add another feed."
                    : "Choose another feed or article state."}
            </p>
            <button
                className="secondary-button"
                type="button"
                onClick={showManageFeeds ? onManageFeeds : onShowAll}
            >
                {label}
            </button>
        </section>
    );
}
