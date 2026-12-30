import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { demoLink } from "../demo-link";
import { focusOnKeyboard } from "../entry-motion";
import { usePageTurn } from "./page-turn";
import type { PageAction, ReadingProgress } from "./reading";
import { stories } from "./stories";

export function Newspaper({
    progress,
    paused,
    reading,
    turn,
}: {
    progress: ReadingProgress;
    paused: boolean;
    reading: boolean;
    turn: (action: PageAction) => void;
}) {
    const index = progress.page ?? 0;
    const sheet = usePageTurn(reading ? index : null, paused, turn);
    const story = stories[index];
    const last = !progress.unread.length;
    if (!story) {
        return null;
    }
    const href = demoLink(story.demoPath);
    return (
        <article
            aria-label="feedfold"
            ref={reading ? focusOnKeyboard : null}
            tabIndex={-1}
            className="newspaper"
        >
            <header>
                feedfold
                <button
                    type="button"
                    aria-label="Close paper"
                    onClick={() => turn("close")}
                >
                    <X aria-hidden="true" />
                </button>
            </header>
            <div className="newspaper-progress" aria-hidden="true">
                {stories.map((item, i) => (
                    <span
                        key={item.feature}
                        className={
                            progress.read.includes(i) ? "read" : undefined
                        }
                    />
                ))}
            </div>
            <div
                ref={sheet}
                className="newspaper-sheet"
                aria-live="polite"
                aria-atomic="true"
            >
                {/* All pages share one grid cell so the controls stay put as the text wraps. */}
                {stories.map((item, i) => (
                    <div
                        key={item.feature}
                        inert={i !== index}
                        aria-hidden={i !== index}
                    >
                        <h2>{item.feature}</h2>
                        <p>{item.text}</p>
                    </div>
                ))}
            </div>
            <footer>
                {href && <a href={href}>Open demo ↗</a>}
                <div className="newspaper-navigation">
                    <button
                        type="button"
                        aria-label="Previous article"
                        aria-keyshortcuts="k ArrowLeft"
                        onClick={() => turn("previous")}
                    >
                        <ArrowLeft aria-hidden="true" />
                    </button>
                    <span>
                        {String(index + 1).padStart(2, "0")} / {stories.length}
                    </span>
                    <button
                        type="button"
                        aria-label={last ? "Finish reading" : "Next article"}
                        aria-keyshortcuts="j ArrowRight"
                        onClick={() => turn("next")}
                    >
                        {last ? "Finish" : <ArrowRight aria-hidden="true" />}
                    </button>
                </div>
            </footer>
        </article>
    );
}
