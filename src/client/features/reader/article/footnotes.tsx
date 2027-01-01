import { Popover } from "@base-ui/react/popover";
import { useCallback } from "react";
import { bindArticleGallery } from "./article-images.js";
import type { ImageLightboxState } from "./image-lightbox.js";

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

// Keep each run of standalone endnotes in its original place in the article.
function noteListItem(source: HTMLElement) {
    if (source.tagName === "LI") {
        return source;
    }
    let list = source.previousElementSibling;
    if (!list?.matches("ol:has(> li[data-reader-note]:last-child)")) {
        list = document.createElement("ol");
        source.before(list);
    }
    const item = document.createElement("li");
    item.dataset.readerNote = source.dataset.readerNote;
    item.append(...source.childNodes);
    list.append(item);
    source.remove();
    return item;
}

function returnLinks(note: HTMLElement, reference: HTMLAnchorElement) {
    const links = note.querySelectorAll<HTMLAnchorElement>(
        "a[data-reader-note-back]",
    );
    for (const link of links) {
        const parent = link.parentElement;
        link.remove();
        if (parent?.matches("p:empty")) {
            parent.remove();
        }
    }

    const back = links[0] ?? document.createElement("a");
    back.href ||= reference.href;
    back.dataset.readerNoteBack = "";
    back.textContent = "↩";
    const label = reference.textContent.trim();
    back.ariaLabel = `Return to reference ${label}`;
    const marker = back.cloneNode(false) as HTMLAnchorElement;
    marker.dataset.readerNoteLabel = "";
    marker.textContent = `${label}.`;
    marker.ariaLabel = `${label}. Return to text`;

    // Follow the last paragraph through any block wrappers.
    let end = note;
    while (
        end.lastElementChild instanceof HTMLElement &&
        end.lastElementChild.matches("div, p")
    ) {
        end = end.lastElementChild;
    }
    if (!/\s$/.test(end.textContent)) {
        end.append("\u00a0");
    }
    end.append(back);
    note.prepend(marker);
    return [marker, back];
}

export function linkFootnotes(article: DocumentFragment, preview: Preview) {
    const anchors = article.querySelectorAll<HTMLAnchorElement>(
        "a[data-reader-note-ref]",
    );
    // Check actual siblings so we keep any text or punctuation between links.
    let previous: Element | undefined;
    for (const anchor of anchors) {
        const marker = anchor.closest("sup") ?? anchor;
        if (marker.previousSibling === previous) {
            const separator = document.createElement("sup");
            separator.className = "footnote-separator";
            separator.textContent = ",\u00a0";
            marker.before(separator);
        }
        previous = marker;
    }
    const references = Map.groupBy(
        anchors,
        (link) => link.dataset.readerNoteRef,
    );
    let numberOffset: number | undefined;
    for (const source of article.querySelectorAll<HTMLElement>(
        "[data-reader-note]",
    )) {
        const links = references.get(source.dataset.readerNote);
        if (!links?.[0]) {
            continue;
        }
        const note = noteListItem(source);
        note.tabIndex = -1;
        // A single note may be cited at several points in the article.
        let origin = links[0];
        // Restart feed-wide numbering at one, preserving gaps for uncited items.
        const label = origin.textContent.trim();
        if (/^\d+$/.test(label)) {
            numberOffset ??= Number(label) - 1;
            if (numberOffset) {
                for (const reference of links) {
                    (reference.querySelector("sup") ?? reference).textContent =
                        String(Number(label) - numberOffset);
                }
            }
        }
        for (const back of returnLinks(note, origin)) {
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
    onPreviewImage: (gallery: ImageLightboxState) => void,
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
    // Place the portal's controls immediately after the reference in the tab order.
    const controls = [
        reference,
        ...panel.querySelectorAll<HTMLElement>("a[href], button"),
    ];
    const unbindGallery = bindArticleGallery(panel, (gallery) => {
        onClose();
        onPreviewImage({ ...gallery, returnFocus: reference });
    });
    reference.onkeydown = panel.onkeydown = (event) => {
        if (event.key === "Escape") {
            event.stopPropagation();
            reference.focus({ preventScroll: true });
            onClose();
            return;
        }
        if (event.key !== "Tab" || !(event.target instanceof HTMLElement)) {
            return;
        }
        const index = controls.indexOf(event.target);
        const next = controls[index + (event.shiftKey ? -1 : 1)];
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
        unbindGallery();
        window.clearTimeout(timeout);
        reference.onpointerleave = panel.onpointerleave = null;
        reference.onblur = reference.onkeydown = panel.onkeydown = null;
    };
}

export function FootnotePreview({
    footnote: { reference, note },
    onPreviewImage,
    onClose,
}: {
    footnote: Footnote;
    onPreviewImage: (gallery: ImageLightboxState) => void;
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
                                ? connectPreview(
                                      reference,
                                      panel,
                                      onPreviewImage,
                                      onClose,
                                  )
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
