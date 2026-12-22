import type { Suggestion } from "./feeds";

export function Compact({ feed }: { feed: Suggestion }) {
    return (
        <>
            <strong>{feed.title}</strong>
            <span className="topic">{feed.topic}</span>
        </>
    );
}
