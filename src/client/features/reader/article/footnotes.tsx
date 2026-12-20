import { Popover } from "@base-ui/react/popover";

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
    reference.onpointerleave = (event) => {
        if (event.pointerType === "mouse") {
            hide();
        }
    };
    reference.onfocus = () => {
        if (reference.matches(":focus-visible")) {
            show();
        }
    };
    reference.onblur = hide;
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

export function FootnotePreview({
    footnote: { reference, note },
    onClose,
}: {
    footnote: Footnote;
    onClose: () => void;
}) {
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
                    className="overlay-positioner footnote-positioner"
                    anchor={reference}
                    side="top"
                    sideOffset={6}
                    collisionPadding={8}
                >
                    <Popover.Popup
                        className="article-content footnote-preview"
                        aria-label={`Footnote ${reference.textContent}`}
                        initialFocus={false}
                        finalFocus={false}
                    >
                        <Popover.Arrow className="footnote-arrow" />
                        <div
                            ref={(element) => {
                                if (element) {
                                    previewContent(element, note);
                                }
                            }}
                        />
                    </Popover.Popup>
                </Popover.Positioner>
            </Popover.Portal>
        </Popover.Root>
    );
}
