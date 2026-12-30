import type { RefObject } from "react";
import { BrandLogo } from "../../../ui/brand";
import { interactionMotionIsInstant } from "../../../ui/motion";
import type { ReadingProgress } from "../newspaper/reading";
import { stories } from "../newspaper/stories";
import { ReaderArt } from "../reader-art";
import etchings from "./illustrations.svg";
import "./pocket-guide.css";

type EtchingName =
    | (typeof stories)[number]["etching"]
    | "cover"
    | "cut"
    | "fold";

function Etching({ name }: { name: EtchingName }) {
    return (
        <svg aria-hidden="true">
            <use href={`${etchings}#print-${name}`} />
        </svg>
    );
}

function handleToggle(dialog: HTMLDialogElement) {
    if (dialog.open) {
        dialog.querySelector<HTMLButtonElement>("button")?.focus({
            preventScroll: true,
        });
        return;
    }
    void Promise.allSettled(
        dialog.getAnimations().map((animation) => animation.finished),
    ).then(() => {
        if (!dialog.open && !dialog.getAnimations().length) {
            dialog.removeAttribute("data-exiting");
        }
    });
}

// The two outer leaves are the covers. The other six follow the reader's
// discovery order, then any unread pages needed to fill one sheet.
function guidePages({ read, unread }: ReadingProgress) {
    return [...read, ...unread].slice(0, 6);
}

export function PocketGuide({
    dialog,
    progress,
    onOpenChange,
}: {
    dialog: RefObject<HTMLDialogElement | null>;
    progress: ReadingProgress;
    onOpenChange: (open: boolean) => void;
}) {
    const pages = guidePages(progress);
    return (
        <dialog
            ref={dialog}
            className="pocket-guide"
            aria-label="Pocket guide"
            onPointerDown={(event) => {
                event.currentTarget.closedBy = "any";
            }}
            onBeforeToggle={(event) => {
                const open = event.newState === "open";
                const element = event.currentTarget;
                // Z can open the preview during a swipe. Only dismiss it
                // with a pointer press that started after it opened.
                element.closedBy = "closerequest";
                element.inert = !open;
                element.toggleAttribute(
                    "data-exiting",
                    !open && !interactionMotionIsInstant(),
                );
                onOpenChange(open);
            }}
            onToggle={(event) => handleToggle(event.currentTarget)}
        >
            <div className="pocket-book">
                {/* Imposition for one cut and three folds. Turn the top row upside down. */}
                {[5, 4, 3, 2, 6, 7].map((n) => {
                    const story = stories[pages[n - 2] ?? 0];
                    return (
                        story && (
                            <section key={n} className="leaf">
                                <div className="running">
                                    <span>feedfold</span>
                                    <span>0{n}</span>
                                </div>
                                <Etching name={story.etching} />
                                <strong>{story.feature}</strong>
                                <p>{story.text}</p>
                                <div className="tail">feedfold.com</div>
                            </section>
                        )
                    );
                })}
                <section className="leaf last">
                    <div className="running">
                        Bindery <span>08</span>
                    </div>
                    <Etching name="fold" />
                    <strong>How to fold it</strong>
                    <p>
                        Crease the dotted lines. Unfold the sheet and cut only
                        the blue line. Fold lengthwise, print side out. Push the
                        ends together until the cut opens into a diamond. Close
                        the booklet with the cover in front.
                    </p>
                    <div className="tail">feedfold.com</div>
                </section>
                <section className="leaf first">
                    <div className="mast">
                        <BrandLogo />
                        feedfold
                    </div>
                    <div className="front">
                        <Etching name="cover" />
                        <strong>
                            Pocket
                            <br />
                            <i>guide</i>
                        </strong>
                        <ReaderArt />
                    </div>
                    <div className="series">Six features</div>
                </section>
                <div className="cuts">
                    <Etching name="cut" />
                </div>
            </div>
            <div className="binding">
                <button type="button" onClick={() => dialog.current?.close()}>
                    ← Back
                </button>
                <span>
                    Print on one side. Fold along the dotted lines. Cut only the
                    blue line.
                </span>
                <button type="button" onClick={() => window.print()}>
                    Print a copy ↗
                </button>
            </div>
        </dialog>
    );
}
