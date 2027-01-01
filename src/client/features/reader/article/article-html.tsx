import {
    type ReactPortal,
    useEffect,
    useEffectEvent,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import { preloadMathFonts } from "../../../fonts/preload.js";
import { PassageToggle } from "../../../ui/passage-fold.js";
import { bindArticleGallery, prepareArticleImages } from "./article-images.js";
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

export function ArticleHtml({
    sanitizedHtml,
    className = "article-content",
}: {
    sanitizedHtml: string;
    className?: string;
}) {
    const [footnote, setFootnote] = useState<Footnote | null>(null);
    const [lightbox, setLightbox] = useState<ImageLightboxState | null>(null);
    return (
        <>
            <ArticleMarkup
                html={sanitizedHtml}
                className={className}
                onFootnote={setFootnote}
                onImage={setLightbox}
            />
            {footnote && (
                <FootnotePreview
                    reference={footnote.reference}
                    onClose={() => setFootnote(null)}
                >
                    <ArticleMarkup
                        html={footnote.html}
                        onImage={(gallery) => {
                            setLightbox({
                                ...gallery,
                                returnFocus: footnote.reference,
                            });
                            setFootnote(null);
                        }}
                    />
                </FootnotePreview>
            )}
            {lightbox && (
                <ImageLightbox
                    state={lightbox}
                    onClose={() => setLightbox(null)}
                />
            )}
        </>
    );
}

function articleControls(content: DocumentFragment) {
    const controls: ReactPortal[] = [];
    for (const source of content.querySelectorAll<HTMLTemplateElement>(
        "template[data-reader-hidden]",
    )) {
        const wrapper = document.createElement("div");
        wrapper.className = "article-hidden-passage";
        source.replaceWith(wrapper);
        controls.push(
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
                String(controls.length),
            ),
        );
    }
    for (const block of content.querySelectorAll("pre")) {
        const wrapper = document.createElement("div");
        wrapper.className = "article-code-block";
        block.before(wrapper);
        wrapper.append(block);
        controls.push(
            createPortal(
                <CopyCodeButton getText={() => block.textContent ?? ""} />,
                wrapper,
                String(controls.length),
            ),
        );
    }
    return controls;
}

function prepareArticle(
    html: string,
    onFootnote?: (note: Footnote | null) => void,
) {
    // Set image loading before the browser starts fetching a long post.
    const template = document.createElement("template");
    template.innerHTML = html;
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
    onFootnote?.(null);
    if (onFootnote && html.includes("data-reader-note-ref")) {
        linkFootnotes(template.content, onFootnote);
    }
    return {
        content: template.content,
        controls: articleControls(template.content),
    };
}

function ArticleMarkup({
    html,
    className,
    onFootnote,
    onImage,
}: {
    html: string;
    className?: string;
    onFootnote?: (note: Footnote | null) => void;
    onImage: (gallery: ImageLightboxState) => void;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const rendered = useRef<{
        html: string;
        pending: HTMLImageElement[];
    } | null>(null);
    const openImage = useEffectEvent(onImage);
    const [controls, setControls] = useState<ReactPortal[]>([]);

    useLayoutEffect(() => {
        const container = containerRef.current;
        if (!container) {
            return;
        }

        // React can reconnect effects while the same article is on screen.
        // Replacing its nodes would discard text selections and restart media.
        if (rendered.current?.html !== html) {
            const { content, controls: embedded } = prepareArticle(
                html,
                onFootnote,
            );
            const pending = prepareArticleImages(content);
            container.replaceChildren(content);
            rendered.current = { html, pending };
            setControls((current) =>
                embedded.length || current.length ? embedded : current,
            );
        }
        return bindArticleGallery(
            container,
            rendered.current.pending,
            openImage,
        );
    }, [html, onFootnote]);

    useEffect(() => {
        const container = containerRef.current;
        if (
            !html ||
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
    }, [html]);

    return (
        <>
            <div ref={containerRef} className={className} dir="auto" />
            {controls}
        </>
    );
}
