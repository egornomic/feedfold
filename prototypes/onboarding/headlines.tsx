import { useQuery } from "@tanstack/react-query";
import { headline, preview, type Suggestion, storyLink } from "./feeds";

function elapsed(date: string) {
    const minutes = Math.floor((Date.now() - Date.parse(date)) / 60000);
    if (minutes < 1) {
        return "Just now";
    }
    if (minutes < 60) {
        return `${minutes}m ago`;
    }
    return minutes < 1440
        ? `${Math.floor(minutes / 60)}h ago`
        : `${Math.floor(minutes / 1440)}d ago`;
}

export function Headlines({ feed }: { feed: Suggestion }) {
    const { data, isPending, error, refetch } = useQuery(preview(feed.url));
    const story = data?.articles[0];
    return (
        <>
            <div className="byline">
                <strong>{feed.title}</strong>
                {story?.publishedAt && (
                    <time dateTime={story.publishedAt}>
                        {elapsed(story.publishedAt)}
                    </time>
                )}
            </div>
            {isPending ? (
                <span
                    className="skeleton"
                    role="status"
                    aria-label="Loading headline"
                />
            ) : error ? (
                <button
                    type="button"
                    className="retry"
                    onClick={() => void refetch()}
                >
                    Retry headline
                </button>
            ) : story ? (
                <a
                    className="story"
                    href={storyLink(story)}
                    target="_blank"
                    rel="noreferrer"
                >
                    {headline(story)}
                </a>
            ) : (
                <span className="topic">{feed.topic}</span>
            )}
        </>
    );
}
