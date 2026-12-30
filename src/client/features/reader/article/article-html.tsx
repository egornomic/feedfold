import {
    createElement,
    Fragment,
    memo,
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import { preloadMathFonts } from "../../../fonts/preload.js";
import { PassageToggle } from "../../../ui/passage-fold.js";
import { CopyCodeButton } from "./code-block.js";
import { type Footnote, FootnotePreview, linkFootnotes } from "./footnotes.js";
import {
    ImageLightbox,
    type ImageLightboxItem,
    type ImageLightboxState,
} from "./image-lightbox.js";

const MATH_DELIMITER = /\$\$|\\[([]|\\begin\{/;
const ARTICLE_IMAGES = "img[src], img[data-original-src]";
const TRACKING_PIXEL_SIZE = 1;

function loadImage(image: HTMLImageElement) {
    image.loading = "eager";
    if (image.dataset.originalSrc) {
        image.src = image.dataset.originalSrc;
        delete image.dataset.originalSrc;
    }
}

function imageLabel(image: HTMLImageElement): string {
    return (
        image.alt.trim() ||
        image
            .closest("figure")
            ?.querySelector("figcaption")
            ?.textContent?.trim() ||
        image.title.trim()
    );
}

function isPreviewableImage(image: HTMLImageElement): boolean {
    const declaredWidth = Number.parseFloat(image.getAttribute("width") ?? "");
    const declaredHeight = Number.parseFloat(
        image.getAttribute("height") ?? "",
    );
    const isDeclaredTrackingPixel =
        declaredWidth > 0 &&
        declaredHeight > 0 &&
        declaredWidth <= TRACKING_PIXEL_SIZE &&
        declaredHeight <= TRACKING_PIXEL_SIZE;
    const isLoadedTrackingPixel =
        image.complete &&
        image.naturalWidth > 0 &&
        image.naturalHeight > 0 &&
        image.naturalWidth <= TRACKING_PIXEL_SIZE &&
        image.naturalHeight <= TRACKING_PIXEL_SIZE;
    return !isDeclaredTrackingPixel && !isLoadedTrackingPixel;
}

export function HiddenPassage({
    unit,
    count,
    children,
}: {
    unit: string;
    count: number;
    children: React.ReactNode;
}) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <PassageToggle
                unit={unit}
                count={count}
                open={open}
                onToggle={() => setOpen(!open)}
            />
            {open && children}
        </>
    );
}

// Replacing unchanged inner HTML collapses any native text range inside it.
export const ArticleHtml = memo(function ArticleHtml({
    sanitizedHtml,
    className = "article-content",
}: {
    sanitizedHtml: string;
    className?: string;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [footnote, setFootnote] = useState<Footnote | null>(null);
    const [lightbox, setLightbox] = useState<ImageLightboxState | null>(null);
    const [passages, setPassages] = useState<
        Array<{ wrapper: HTMLDivElement; source: HTMLTemplateElement }>
    >([]);
    const [codeBlocks, setCodeBlocks] = useState<
        Array<{ block: HTMLPreElement; wrapper: HTMLDivElement }>
    >([]);

    useLayoutEffect(() => {
        // Set image loading before the browser starts fetching a long post.
        const template = document.createElement("template");
        template.innerHTML = sanitizedHtml;
        // Use the first letter of each italic run to select its script. Symbols
        // can belong to several ranges, so let layout choose their font.
        const italic = Array.from(
            template.content.querySelectorAll("em, i, cite, var, dfn"),
            (element) => element.textContent.match(/[\p{Letter}0-9]/u)?.[0],
        ).join("");
        if (italic) {
            void document.fonts?.load(
                'italic 1em "IBM Plex Sans Variable"',
                italic,
            );
        }
        const container = containerRef.current;
        if (!container) {
            return;
        }
        const hidden = Array.from(
            template.content.querySelectorAll<HTMLTemplateElement>(
                "template[data-reader-hidden]",
            ),
            (source) => {
                const wrapper = document.createElement("div");
                wrapper.className = "article-hidden-passage";
                source.replaceWith(wrapper);
                return { wrapper, source };
            },
        );
        setPassages((current) =>
            hidden.length || current.length ? hidden : current,
        );
        // Native lazy loading can request several screens at once on slow links.
        // Leave picture and srcset selection to the browser.
        const pending: HTMLImageElement[] = [];
        for (const image of template.content.querySelectorAll("img")) {
            if (!image.hasAttribute("alt")) {
                image.alt = imageLabel(image);
            }
            image.referrerPolicy = "no-referrer";
            image.decoding = "async";
            image.loading = "lazy";
            if (
                !image.src ||
                image.srcset ||
                image.closest("picture") ||
                !isPreviewableImage(image)
            ) {
                continue;
            }
            // A linked image can be one of several inline images in the
            // same paragraph. Only reserve a photo-sized box for a block.
            const wrapper = image.closest("a") ?? image;
            if (
                !image.hasAttribute("height") &&
                (wrapper.parentNode === template.content ||
                    image.closest("figure") ||
                    (wrapper.parentElement?.childElementCount === 1 &&
                        !wrapper.parentElement.textContent?.trim()))
            ) {
                image.dataset.pendingSize = "";
                const clearSize = () =>
                    image.removeAttribute("data-pending-size");
                image.addEventListener("load", clearSize, { once: true });
                image.addEventListener("error", clearSize, { once: true });
            }
            if (typeof IntersectionObserver !== "undefined") {
                image.dataset.originalSrc = image.src;
                pending.push(image);
                image.removeAttribute("src");
            }
        }
        setFootnote(null);
        if (sanitizedHtml.includes("data-reader-note-ref")) {
            linkFootnotes(template.content, (preview) => {
                // A preview can be visible long before its endnote scrolls into view.
                if (preview) {
                    for (const image of preview.note.querySelectorAll("img")) {
                        loadImage(image);
                    }
                }
                setFootnote(preview);
            });
        }
        container.replaceChildren(template.content);
        if (!pending.length) {
            return;
        }
        const observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (entry.isIntersecting) {
                        const image = entry.target as HTMLImageElement;
                        observer.unobserve(image);
                        loadImage(image);
                    }
                }
            },
            {
                root: container.closest(
                    ".article-swipe-layer, .article-preload",
                ),
                rootMargin: "320px 0px",
            },
        );
        for (const image of pending) {
            observer.observe(image);
        }
        return () => observer.disconnect();
    }, [sanitizedHtml]);

    useEffect(() => {
        const container = containerRef.current;
        if (
            !sanitizedHtml ||
            !container ||
            !MATH_DELIMITER.test(container.textContent)
        ) {
            return;
        }
        const mathText = container.ownerDocument.createTreeWalker(
            container,
            NodeFilter.SHOW_TEXT,
            {
                acceptNode(node) {
                    return MATH_DELIMITER.test(node.textContent ?? "") &&
                        !node.parentElement?.closest(
                            "script, noscript, style, textarea, pre, code, option, .katex",
                        )
                        ? NodeFilter.FILTER_ACCEPT
                        : NodeFilter.FILTER_SKIP;
                },
            },
        );
        const first = mathText.nextNode();
        if (!first?.textContent) {
            return;
        }
        preloadMathFonts(first.textContent);
        let active = true;
        void Promise.all([
            import("katex/contrib/auto-render"),
            import("katex/dist/katex.min.css"),
        ])
            .then(([{ default: renderMathInElement }]) => {
                if (!active) {
                    return;
                }
                renderMathInElement(container, {
                    throwOnError: false,
                    errorColor: "currentColor",
                    ignoredClasses: ["katex"],
                });
            })
            .catch((error: unknown) =>
                console.error("Could not render article equations", error),
            );
        return () => {
            active = false;
        };
    }, [sanitizedHtml]);

    useLayoutEffect(() => {
        if (!sanitizedHtml.includes("<pre")) {
            setCodeBlocks((current) => (current.length ? [] : current));
            return;
        }
        const blocks = Array.from(
            containerRef.current?.querySelectorAll("pre") ?? [],
        );
        const targets = blocks.map((block) => {
            const wrapper = document.createElement("div");
            wrapper.className = "article-code-block";
            block.before(wrapper);
            wrapper.append(block);
            return { block, wrapper };
        });
        setCodeBlocks(targets);
        return () => {
            for (const { block, wrapper } of targets) {
                wrapper.replaceWith(block);
            }
        };
    }, [sanitizedHtml]);

    const openImage = useCallback(
        (image: HTMLImageElement, returnFocus: HTMLElement) => {
            const container = containerRef.current;
            if (!container) {
                return;
            }
            const imageElements = Array.from(
                container.querySelectorAll<HTMLImageElement>(ARTICLE_IMAGES),
            ).filter(isPreviewableImage);
            const index = imageElements.indexOf(image);
            if (index < 0) {
                return;
            }
            setLightbox({
                images: imageElements.map(
                    (image): ImageLightboxItem => ({
                        src:
                            image.dataset.originalSrc ||
                            image.currentSrc ||
                            image.src,
                        alt: imageLabel(image),
                    }),
                ),
                index,
                returnFocus,
            });
        },
        [],
    );

    useLayoutEffect(() => {
        const container = containerRef.current;
        if (!container || !sanitizedHtml.includes("<img")) {
            return;
        }
        const cleanups: Array<() => void> = [];
        let position = 0;
        for (const image of container.querySelectorAll<HTMLImageElement>(
            ARTICLE_IMAGES,
        )) {
            if (!isPreviewableImage(image)) {
                continue;
            }
            const label = imageLabel(image) || `Image ${position + 1}`;
            position++;
            const link = image.closest<HTMLAnchorElement>("a[href]");
            const content = image.closest("picture") ?? image;
            let trigger: HTMLElement;
            if (link) {
                trigger = link;
            } else {
                const button = document.createElement("button");
                button.type = "button";
                content.before(button);
                button.append(content);
                if (!image.alt) {
                    image.addEventListener(
                        "error",
                        () => {
                            image.hidden = true;
                            button.append(label);
                            button.title = "Open to retry loading this image";
                        },
                        { once: true },
                    );
                }
                trigger = button;
            }
            const originalLabel = trigger.getAttribute("aria-label");
            trigger.dataset.imageLightboxTrigger = "";
            if (!originalLabel && !trigger.textContent?.trim()) {
                trigger.setAttribute("aria-label", `Enlarge image: ${label}`);
            }
            const activate = (event: MouseEvent) => {
                if (
                    event.target !== image &&
                    event.target !== content &&
                    event.target !== trigger
                ) {
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                openImage(image, trigger);
            };
            const cleanup = () => {
                trigger.removeEventListener("click", activate);
                image.removeEventListener("load", checkSize);
                delete trigger.dataset.imageLightboxTrigger;
                if (originalLabel === null) {
                    trigger.removeAttribute("aria-label");
                }
                if (!link) {
                    trigger.replaceWith(content);
                }
            };
            const checkSize = () => {
                if (!isPreviewableImage(image)) {
                    cleanup();
                }
            };
            trigger.addEventListener("click", activate);
            image.addEventListener("load", checkSize);
            cleanups.push(cleanup);
        }
        return () => {
            for (const cleanup of cleanups) {
                cleanup();
            }
        };
    }, [sanitizedHtml, openImage]);

    return createElement(
        Fragment,
        null,
        createElement("div", { ref: containerRef, className, dir: "auto" }),
        ...passages.map(({ wrapper, source }, index) =>
            createPortal(
                <HiddenPassage
                    unit={source.dataset.readerHidden ?? "paragraph"}
                    count={source.content.childElementCount}
                >
                    <ArticleHtml
                        sanitizedHtml={source.innerHTML}
                        className="article-original-passage"
                    />
                </HiddenPassage>,
                wrapper,
                `passage-${index}`,
            ),
        ),
        ...codeBlocks.map(({ block, wrapper }, index) =>
            createPortal(
                createElement(CopyCodeButton, {
                    getText: () => block.textContent ?? "",
                }),
                wrapper,
                String(index),
            ),
        ),
        footnote
            ? createElement(FootnotePreview, {
                  footnote,
                  onClose: () => setFootnote(null),
              })
            : null,
        lightbox
            ? createElement(ImageLightbox, {
                  state: lightbox,
                  onClose: () => setLightbox(null),
              })
            : null,
    );
});
