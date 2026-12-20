import { Popover } from "@base-ui/react/popover";

export interface Footnote {
    reference: HTMLAnchorElement;
    note: HTMLLIElement;
}

function previewContent(element: HTMLDivElement, note: HTMLLIElement) {
    const copy = note.cloneNode(true) as HTMLLIElement;
    for (const back of copy.querySelectorAll('a[href*="#fnref"]')) {
        back.remove();
    }
    element.replaceChildren(...copy.childNodes);
}

function jumpTo(target: HTMLElement) {
    target.scrollIntoView({ block: "center" });
    target.focus({ preventScroll: true });
}

export function linkFootnotes(
    article: DocumentFragment,
    preview: (footnote: Footnote | null) => void,
) {
    // Sanitization removes publisher IDs. Pair the two surviving links within
    // this article so identical note numbers in other posts never collide.
    const backlinks = new Map<string, HTMLAnchorElement>();
    for (const back of article.querySelectorAll<HTMLAnchorElement>(
        'li a[href*="#fnref"]',
    )) {
        backlinks.set(back.href.replace("#fnref", "#fn"), back);
    }
    for (const reference of article.querySelectorAll<HTMLAnchorElement>(
        'a[href*="#fn"]',
    )) {
        const back = backlinks.get(reference.href);
        const note = back?.closest("li");
        if (!back || !note) {
            continue;
        }
        note.tabIndex = -1;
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
            jumpTo(note);
        };
        back.onclick = (event) => {
            event.preventDefault();
            jumpTo(reference);
        };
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
