import { Popover } from "@base-ui/react/popover";
import { useCallback } from "react";

export interface Footnote {
    reference: HTMLAnchorElement;
    note: HTMLElement;
}

function previewContent(element: HTMLDivElement, note: HTMLElement) {
    const copy = note.cloneNode(true) as HTMLElement;
    for (const back of copy.querySelectorAll("[data-reader-note-back]")) {
        back.remove();
    }
    element.replaceChildren(...copy.childNodes);
}

function jumpTo(target: HTMLElement) {
    target.scrollIntoView({ block: "center" });
    target.focus({ preventScroll: true });
}

function highlightLine(reference: HTMLAnchorElement) {
    // Keep the line's normal height and position, outside any superscript.
    const line = document.createElement("span");
    line.className = "footnote-return";
    (reference.closest("sup") ?? reference).before(line);
    line.animate(
        [{ opacity: 1, offset: 0.55 }, { opacity: 0 }],
        1600,
    ).onfinish = () => line.remove();
}

type Preview = (footnote: Footnote | null) => void;

function bindReference(
    { reference, note }: Footnote,
    preview: Preview,
    follow: () => void,
) {
    const show = () => preview({ reference, note });
    const hide = () => preview(null);
    reference.onpointerenter = (event) => {
        if (event.pointerType === "mouse") {
            show();
        }
    };
    reference.onfocus = () => {
        if (reference.matches(":focus-visible")) {
            show();
        }
    };
    // WebKit can report a tap as a mouse click after the touch ends.
    let tapped = false;
    reference.onpointerdown = (event) => {
        tapped = event.pointerType === "touch";
    };
    reference.onclick = (event) => {
        event.preventDefault();
        if (tapped && event.detail > 0) {
            show();
            return;
        }
        hide();
        follow();
    };
}

function returnLinks(note: HTMLElement, reference: HTMLAnchorElement) {
    const links = [
        ...note.querySelectorAll<HTMLAnchorElement>("a[data-reader-note-back]"),
    ];
    if (links.length) {
        return links;
    }
    const back = document.createElement("a");
    back.href = reference.href;
    back.dataset.readerNoteBack = "";
    note.append(" ", back);
    return [back];
}

export function linkFootnotes(article: DocumentFragment, preview: Preview) {
    const references = Map.groupBy(
        article.querySelectorAll<HTMLAnchorElement>("a[data-reader-note-ref]"),
        (link) => link.dataset.readerNoteRef,
    );
    for (const note of article.querySelectorAll<HTMLElement>(
        "[data-reader-note]",
    )) {
        const links = references.get(note.dataset.readerNote);
        if (!links?.[0]) {
            continue;
        }
        note.tabIndex = -1;
        // A single note may be cited at several points in the article.
        let origin = links[0];
        if (note.tagName === "LI") {
            note.dataset.readerNoteLabel = origin.textContent.trim();
        }
        for (const back of returnLinks(note, origin)) {
            if (!back.textContent.trim()) {
                back.textContent = "↩";
            }
            back.onclick = (event) => {
                event.preventDefault();
                jumpTo(origin);
                preview(null);
                highlightLine(origin);
            };
        }
        for (const reference of links) {
            bindReference({ reference, note }, preview, () => {
                origin = reference;
                jumpTo(note);
            });
        }
    }
}

function connectPreview(
    reference: HTMLAnchorElement,
    panel: HTMLDivElement,
    onClose: () => void,
) {
    let timeout: number;
    function leave(event: PointerEvent) {
        if (event.pointerType !== "mouse" || event.buttons) {
            return;
        }
        window.clearTimeout(timeout);
        timeout = window.setTimeout(() => {
            if (
                !reference.matches(":hover, :focus-visible") &&
                !panel.matches(":hover, :has(:focus-visible)")
            ) {
                onClose();
            }
        }, 180);
    }
    reference.onpointerleave = panel.onpointerleave = leave;
    reference.onblur = ({ relatedTarget }) => {
        if (!(relatedTarget instanceof Node && panel.contains(relatedTarget))) {
            onClose();
        }
    };
    // Place the portal's links immediately after the reference in the tab order.
    const links = [
        reference,
        ...panel.querySelectorAll<HTMLAnchorElement>("a[href]"),
    ];
    reference.onkeydown = panel.onkeydown = (event) => {
        if (event.key === "Escape") {
            event.stopPropagation();
            reference.focus({ preventScroll: true });
            onClose();
            return;
        }
        if (
            event.key !== "Tab" ||
            !(event.target instanceof HTMLAnchorElement)
        ) {
            return;
        }
        const index = links.indexOf(event.target);
        const next = links[index + (event.shiftKey ? -1 : 1)];
        if (next) {
            event.preventDefault();
            next.focus();
        } else if (!event.shiftKey) {
            // Let the browser continue to the next link in the article.
            reference.focus({ preventScroll: true });
            onClose();
        }
    };
    return () => {
        window.clearTimeout(timeout);
        reference.onpointerleave = panel.onpointerleave = null;
        reference.onblur = reference.onkeydown = panel.onkeydown = null;
    };
}

export function FootnotePreview({
    footnote: { reference, note },
    onClose,
}: {
    footnote: Footnote;
    onClose: () => void;
}) {
    const setContent = useCallback(
        (element: HTMLDivElement | null) => {
            if (element) {
                previewContent(element, note);
            }
        },
        [note],
    );
    return (
        <Popover.Root
            open
            onOpenChange={(open) => {
                if (!open) {
                    onClose();
                }
            }}
        >
            <Popover.Portal>
                <Popover.Positioner
                    className="overlay-positioner"
                    anchor={reference}
                    side="top"
                    sideOffset={6}
                    collisionPadding={8}
                >
                    <Popover.Popup
                        ref={(panel) =>
                            panel
                                ? connectPreview(reference, panel, onClose)
                                : undefined
                        }
                        className="article-content footnote-preview"
                        aria-label={`Footnote ${reference.textContent}`}
                        initialFocus={false}
                        finalFocus={false}
                    >
                        <Popover.Arrow className="footnote-arrow" />
                        <div ref={setContent} />
                    </Popover.Popup>
                </Popover.Positioner>
            </Popover.Portal>
        </Popover.Root>
    );
}
