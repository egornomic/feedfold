import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { headline, preview, type Suggestion, storyLink } from "./feeds";

export function Peek({ feed }: { feed: Suggestion }) {
    const [open, setOpen] = useState(false);
    const id = useId();
    const { data, isPending, error, refetch } = useQuery({
        ...preview(feed.url),
        enabled: open,
    });
    const panel = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (open && !isPending) {
            panel.current?.scrollIntoView({ block: "nearest" });
        }
    }, [open, isPending]);
    return (
        <>
            <button
                type="button"
                className="peek"
                aria-expanded={open}
                aria-controls={id}
                onClick={() => setOpen(!open)}
            >
                <strong>{feed.title}</strong>
                <span>
                    {open ? "Hide articles" : "Preview articles"}{" "}
                    <ChevronDown size={14} />
                </span>
            </button>
            <div ref={panel} className="preview" id={id} hidden={!open}>
                {open &&
                    (isPending ? (
                        <span role="status">Loading articles…</span>
                    ) : error ? (
                        <button
                            className="quiet-button"
                            type="button"
                            onClick={() => void refetch()}
                        >
                            Retry preview
                        </button>
                    ) : data.articles.length ? (
                        data.articles.map((story) => (
                            <a
                                className="story"
                                href={storyLink(story)}
                                key={story.url || headline(story)}
                                target="_blank"
                                rel="noreferrer"
                            >
                                {headline(story)}
                            </a>
                        ))
                    ) : (
                        "No articles yet."
                    ))}
            </div>
        </>
    );
}
