import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowUpRight, Rss } from "lucide-react";
import { useState } from "react";
import { BrandIdentity } from "../../src/client/ui/brand";
import { headline, preview, type Subscription, storyLink } from "./feeds";

function ReadingList({ feed }: { feed: Subscription }) {
    const { data, isPending, error, refetch } = useQuery(preview(feed.url));
    return (
        <section>
            <h2>
                {feed.folder && <span>{feed.folder} / </span>}
                {feed.title}
            </h2>
            {isPending ? (
                <p role="status">Fetching your first articles…</p>
            ) : error ? (
                <>
                    <p role="alert">{error.message}</p>
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={() => void refetch()}
                    >
                        Retry
                    </button>
                </>
            ) : data.articles.length ? (
                data.articles.map((story) => (
                    <a
                        className="entry"
                        key={story.url || headline(story)}
                        href={storyLink(story)}
                        target="_blank"
                        rel="noreferrer"
                    >
                        <span>{headline(story)}</span>
                        {story.url && <ArrowUpRight size={16} />}
                    </a>
                ))
            ) : (
                <p>No articles yet.</p>
            )}
        </section>
    );
}

export function Reader({
    feeds,
    back,
}: {
    feeds: Subscription[];
    back: () => void;
}) {
    const [limit, setLimit] = useState(5);
    return (
        <main className="reader">
            <header className="login-topbar">
                <BrandIdentity />
                {feeds.length > 0 && (
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={back}
                    >
                        <ArrowLeft size={16} /> Edit feeds
                    </button>
                )}
            </header>
            {feeds.length ? (
                <>
                    <h1>Feed</h1>
                    {feeds.slice(0, limit).map((feed) => (
                        <ReadingList key={feed.url} feed={feed} />
                    ))}
                    {limit < feeds.length && (
                        <button
                            type="button"
                            className="secondary-button"
                            onClick={() => setLimit(limit + 5)}
                        >
                            Load more feeds
                        </button>
                    )}
                </>
            ) : (
                <section className="empty">
                    <Rss size={36} />
                    <h1>Add your first feed</h1>
                    <p>
                        Enter a website or import subscriptions from another
                        reader.
                    </p>
                    <button
                        type="button"
                        onClick={back}
                        className="primary-button"
                    >
                        Add a feed
                    </button>
                </section>
            )}
        </main>
    );
}
