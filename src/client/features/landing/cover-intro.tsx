import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { demoLink } from "./demo-link";

export function CoverIntro({
    finished,
    onRestart,
    children,
}: {
    finished: boolean;
    onRestart: () => void;
    children: ReactNode;
}) {
    const demoUrl = demoLink();
    return (
        <>
            <h1>
                {finished ? "That’s the" : "Read the"}
                <br />
                {finished && "last "}
                <em>{finished ? "page." : "good bits."}</em>
            </h1>
            {finished ? (
                <p>Thanks for reading.</p>
            ) : (
                <ul aria-label="What feedfold does">
                    <li>
                        Follow your favorite websites and channels in one place.
                    </li>{" "}
                    <li>You decide what gets through.</li>
                </ul>
            )}
            <div className="cover-actions">
                {demoUrl && !finished && (
                    <a href={demoUrl}>
                        Try the demo
                        <ArrowRight aria-hidden="true" />
                    </a>
                )}
                {children}
                {finished && (
                    <button type="button" onClick={onRestart}>
                        Read again
                    </button>
                )}
            </div>
        </>
    );
}
