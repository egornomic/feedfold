import {
    createElement,
    Fragment,
    memo,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import { preloadMathFonts } from "../../../fonts/preload.js";
import { PassageToggle } from "../../../ui/passage-fold.js";
import {
    bindArticleGallery,
    loadImage,
    prepareArticleImages,
} from "./article-images.js";
import { CopyCodeButton } from "./code-block.js";
import { type Footnote, FootnotePreview, linkFootnotes } from "./footnotes.js";
import { ImageLightbox, type ImageLightboxState } from "./image-lightbox.js";

const MATH_DELIMITER = /\$\$|\\[([]|\\begin\{/;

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
        const stopObserving = prepareArticleImages(template.content, container);
        container.replaceChildren(template.content);
        const unbindGallery = bindArticleGallery(container, setLightbox);
        return () => {
            stopObserving?.();
            unbindGallery();
        };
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
                  onPreviewImage: setLightbox,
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
