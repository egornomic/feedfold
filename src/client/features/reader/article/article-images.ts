import type {
    ImageLightboxItem,
    ImageLightboxState,
} from "./image-lightbox.js";

const TRACKING_PIXEL_SIZE = 1;

export function loadImage(image: HTMLImageElement) {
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
    if (
        !image.src &&
        !image.dataset.originalSrc &&
        !image.srcset &&
        !image.closest("picture")?.querySelector("source[srcset]")
    ) {
        return false;
    }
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

function galleryItem(image: HTMLImageElement): ImageLightboxItem {
    const alt = imageLabel(image);
    const selected = image.dataset.originalSrc || image.currentSrc;
    if (selected) {
        return { alt, src: selected };
    }

    // Offscreen pictures may not have a currentSrc yet. Let the browser
    // choose from the publisher's sources when the reader reaches this photo.
    const picture = image.closest("picture");
    const sources = Array.from(
        picture?.querySelectorAll<HTMLSourceElement>("source[srcset]") ?? [],
        ({ media, type, sizes, srcset }) => ({
            media,
            type,
            sizes,
            srcSet: srcset,
        }),
    );
    return {
        alt,
        src: image.src,
        srcSet: image.srcset,
        sizes: image.sizes,
        sources,
    };
}

function enablePreview(
    image: HTMLImageElement,
    number: number,
    open: (trigger: HTMLElement) => void,
) {
    const label = imageLabel(image) || `Image ${number}`;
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
        open(trigger);
    };
    const checkSize = () => {
        if (isPreviewableImage(image)) {
            return;
        }
        trigger.removeEventListener("click", activate);
        delete trigger.dataset.imageLightboxTrigger;
        if (originalLabel === null) {
            trigger.removeAttribute("aria-label");
        }
        if (!link) {
            trigger.replaceWith(content);
        }
    };
    trigger.addEventListener("click", activate);
    image.addEventListener("load", checkSize, { once: true });
}

function reserveSpace(image: HTMLImageElement, content: DocumentFragment) {
    // A linked image can be one of several inline images in the
    // same paragraph. Only reserve a photo-sized box for a block.
    const wrapper = image.closest("a") ?? image;
    if (
        !image.hasAttribute("height") &&
        (wrapper.parentNode === content ||
            image.closest("figure") ||
            (wrapper.parentElement?.childElementCount === 1 &&
                !wrapper.parentElement.textContent?.trim()))
    ) {
        image.dataset.pendingSize = "";
        const clearSize = () => image.removeAttribute("data-pending-size");
        image.addEventListener("load", clearSize, { once: true });
        image.addEventListener("error", clearSize, { once: true });
    }
}

export function prepareArticleImages(
    content: DocumentFragment,
    container: HTMLElement,
    open: (gallery: ImageLightboxState) => void,
) {
    // Native lazy loading can request several screens at once on slow links.
    // Leave picture and srcset selection to the browser.
    const pending: HTMLImageElement[] = [];
    let number = 0;
    for (const image of content.querySelectorAll("img")) {
        if (!image.hasAttribute("alt")) {
            image.alt = imageLabel(image);
        }
        image.referrerPolicy = "no-referrer";
        image.decoding = "async";
        image.loading = "lazy";

        if (!isPreviewableImage(image)) {
            continue;
        }
        if (image.src && !image.srcset && !image.closest("picture")) {
            reserveSpace(image, content);
            if (typeof IntersectionObserver !== "undefined") {
                image.dataset.originalSrc = image.src;
                pending.push(image);
                image.removeAttribute("src");
            }
        }
        enablePreview(image, ++number, (returnFocus) => {
            const images = Array.from(container.querySelectorAll("img")).filter(
                isPreviewableImage,
            );
            const index = images.indexOf(image);
            if (index >= 0) {
                open({ images: images.map(galleryItem), index, returnFocus });
            }
        });
    }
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
            root: container.closest(".article-swipe-layer, .article-preload"),
            rootMargin: "320px 0px",
        },
    );
    for (const image of pending) {
        observer.observe(image);
    }
    return () => observer.disconnect();
}
