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
import { CopyCodeButton } from "./code-block.js";
import {
    ImageLightbox,
    type ImageLightboxItem,
    type ImageLightboxState,
} from "./image-lightbox.js";

const TRACKING_PIXEL_SIZE = 1;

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

// Replacing unchanged inner HTML collapses any native text range inside it.
export const ArticleHtml = memo(function ArticleHtml({
    sanitizedHtml,
    className = "article-content",
}: {
    sanitizedHtml: string;
    className?: string;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [lightbox, setLightbox] = useState<ImageLightboxState | null>(null);
    const [codeBlocks, setCodeBlocks] = useState<
        Array<{ block: HTMLPreElement; wrapper: HTMLDivElement }>
    >([]);

    useLayoutEffect(() => {
        // Set image loading before the browser starts fetching a long post.
        const template = document.createElement("template");
        template.innerHTML = sanitizedHtml;
        for (const image of template.content.querySelectorAll("img")) {
            image.loading = "lazy";
            image.decoding = "async";
        }
        containerRef.current?.replaceChildren(template.content);
    }, [sanitizedHtml]);

    useEffect(() => {
        const container = containerRef.current;
        if (!sanitizedHtml || !container) {
            return;
        }
        const mathText = container.ownerDocument.createTreeWalker(
            container,
            NodeFilter.SHOW_TEXT,
            {
                acceptNode(node) {
                    return /\$\$|\\[([]|\\begin\{/.test(
                        node.textContent ?? "",
                    ) &&
                        !node.parentElement?.closest(
                            "script, noscript, style, textarea, pre, code, option, .katex",
                        )
                        ? NodeFilter.FILTER_ACCEPT
                        : NodeFilter.FILTER_SKIP;
                },
            },
        );
        if (!mathText.nextNode()) {
            return;
        }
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
                container.querySelectorAll<HTMLImageElement>("img[src]"),
            ).filter(isPreviewableImage);
            const index = imageElements.indexOf(image);
            if (index < 0) {
                return;
            }
            setLightbox({
                images: imageElements.map(
                    (image): ImageLightboxItem => ({
                        src: image.currentSrc || image.src,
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
        for (const image of container.querySelectorAll<HTMLImageElement>(
            "img[src]",
        )) {
            if (!isPreviewableImage(image)) {
                continue;
            }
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
                trigger = button;
            }
            const originalLabel = trigger.getAttribute("aria-label");
            trigger.dataset.imageLightboxTrigger = "";
            if (!originalLabel && !trigger.textContent?.trim()) {
                trigger.setAttribute(
                    "aria-label",
                    `Enlarge image: ${imageLabel(image) || "Article image"}`,
                );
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
        createElement("div", { ref: containerRef, className }),
        ...codeBlocks.map(({ block, wrapper }, index) =>
            createPortal(
                createElement(CopyCodeButton, {
                    getText: () => block.textContent ?? "",
                }),
                wrapper,
                String(index),
            ),
        ),
        lightbox
            ? createElement(ImageLightbox, {
                  state: lightbox,
                  onClose: () => setLightbox(null),
              })
            : null,
    );
});
