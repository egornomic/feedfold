import type { RefObject } from "react";
import { BrandLogo } from "../../../ui/brand";
import { interactionMotionIsInstant } from "../../../ui/motion";
import { type Edition, pocketPages, stories } from "./edition";
import etchings from "./press.svg";
import { ReaderArt } from "./reader-art";
import "./pocket.css";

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

export function PocketEdition({
    dialog,
    edition,
    onOpenChange,
}: {
    dialog: RefObject<HTMLDialogElement | null>;
    edition: Edition;
    onOpenChange: (open: boolean) => void;
}) {
    const pages = pocketPages(edition);
    return (
        <dialog
            ref={dialog}
            className="pocket-proof"
            aria-label="Your pocket edition"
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
                                    <span>The Rain Edition</span>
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
                            The
                            <br />
                            <i>Rain</i>
                            <br />
                            Edition
                        </strong>
                        <ReaderArt />
                    </div>
                    <div className="series">
                        Six features &nbsp; / &nbsp; Nº 01
                    </div>
                </section>
                <div className="cuts">
                    <Etching name="cut" />
                </div>
            </div>
            <div className="binding">
                <button type="button" onClick={() => dialog.current?.close()}>
                    ← Back to the rain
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
