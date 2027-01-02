import { ExternalLink, X } from "lucide-react";
import {
    type Ref,
    useCallback,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { parseHttpUrl } from "../../../../shared/article-links.js";
import { Modal, useDialog } from "../../../ui/dialog.js";

export interface ImageLightboxItem {
    src: string;
    alt: string;
    srcSet?: string;
    sizes?: string;
    sources?: { srcSet: string; media: string; type: string; sizes: string }[];
}

export interface ImageLightboxState {
    images: ImageLightboxItem[];
    index: number;
    returnFocus: HTMLElement | null;
}

const ZOOM_STEP = 0.05;
const WHEEL_ZOOM_THRESHOLD = 40;
const WHEEL_DELTA_LINE = 1;
const WHEEL_DELTA_PAGE = 2;

interface Pinch {
    distance: number;
    zoom: number;
    imageX: number;
    imageY: number;
}

function clampZoom(zoom: number): number {
    return Math.min(4, Math.max(0.1, zoom));
}

// Gallery shortcuts belong to the viewer as soon as the trigger opens it,
// including keystrokes that arrive before its first animation frame.
function focusCloseButton(button: HTMLButtonElement | null) {
    button?.focus({ preventScroll: true });
}

export function ImageLightbox({
    state,
    onClose,
}: {
    state: ImageLightboxState;
    onClose: () => void;
}) {
    const [index, setIndex] = useState(state.index);
    const zoom = useRef<number | null>(null);
    const fittedSize = useRef<{ width: number; height: number } | null>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const imageRef = useRef<HTMLImageElement>(null);
    const wheelDelta = useRef(0);
    const pinch = useRef<Pinch | null>(null);
    const displayedRequest = useRef(state);
    const dialog = useDialog(onClose, { openRequest: state });
    const image = state.images[index] ?? state.images[0];
    const multiple = state.images.length > 1;

    const setZoom = useCallback(
        (next: number | null, midpoint?: { x: number; y: number }) => {
            zoom.current = next;
            const element = imageRef.current;
            if (!element) {
                return;
            }
            const size = fittedSize.current;
            const zoomed = next !== null && size !== null;
            element.className = zoomed ? "is-zoomed" : "is-fit";
            element.style.width = zoomed ? `${size.width * next}px` : "";
            element.style.height = zoomed ? `${size.height * next}px` : "";
            element.style.maxWidth = zoomed ? "none" : "";
            element.style.maxHeight = zoomed ? "none" : "";
            const stage = stageRef.current;
            const gesture = pinch.current;
            if (!zoomed || !stage || !gesture || !midpoint) {
                return;
            }
            // Keep the same image detail underneath the moving midpoint of the fingers.
            const rect = element.getBoundingClientRect();
            stage.scrollLeft +=
                rect.left + gesture.imageX * rect.width - midpoint.x;
            stage.scrollTop +=
                rect.top + gesture.imageY * rect.height - midpoint.y;
        },
        [],
    );

    const resetView = useCallback(() => {
        setZoom(null);
        fittedSize.current = null;
        wheelDelta.current = 0;
        pinch.current = null;
        if (typeof stageRef.current?.scrollTo === "function") {
            stageRef.current.scrollTo({ top: 0, left: 0 });
        }
    }, [setZoom]);

    const showImage = useCallback(
        (nextIndex: number) => {
            const count = state.images.length;
            if (count < 1) {
                return;
            }
            const normalizedIndex = (nextIndex + count) % count;
            if (normalizedIndex !== index) {
                setIndex(normalizedIndex);
            }
            resetView();
        },
        [index, resetView, state.images],
    );

    useLayoutEffect(() => {
        if (state !== displayedRequest.current) {
            displayedRequest.current = state;
            showImage(state.index);
        }
    }, [showImage, state]);

    const changeZoom = useCallback(
        (direction: number) => {
            const element = imageRef.current;
            if (!element?.naturalWidth) {
                return;
            }
            fittedSize.current ??= element.getBoundingClientRect();
            setZoom(
                clampZoom(
                    Number(
                        ((zoom.current ?? 1) + direction * ZOOM_STEP).toFixed(
                            2,
                        ),
                    ),
                ),
            );
        },
        [setZoom],
    );
    const zoomIn = useCallback(() => changeZoom(1), [changeZoom]);
    const zoomOut = useCallback(() => changeZoom(-1), [changeZoom]);

    const attachStage = useCallback(
        (stage: HTMLDivElement | null) => {
            stageRef.current = stage;
            if (!stage) {
                return;
            }
            const handleTouch = (event: TouchEvent) => {
                const first = event.touches[0];
                const second = event.touches[1];
                const element = imageRef.current;
                if (!first || !second || !element?.naturalWidth) {
                    pinch.current = null;
                    return;
                }
                event.preventDefault();
                const distance = Math.hypot(
                    first.clientX - second.clientX,
                    first.clientY - second.clientY,
                );
                const clientX = (first.clientX + second.clientX) / 2;
                const clientY = (first.clientY + second.clientY) / 2;
                if (event.type === "touchstart" || !pinch.current) {
                    const rect = element.getBoundingClientRect();
                    fittedSize.current ??= rect;
                    pinch.current = {
                        distance,
                        zoom: rect.width / fittedSize.current.width,
                        imageX: (clientX - rect.left) / rect.width,
                        imageY: (clientY - rect.top) / rect.height,
                    };
                    return;
                }
                setZoom(
                    clampZoom(
                        (pinch.current.zoom * distance) /
                            pinch.current.distance,
                    ),
                    {
                        x: clientX,
                        y: clientY,
                    },
                );
            };
            const endTouch = (event: TouchEvent) => {
                if (pinch.current) {
                    event.preventDefault();
                }
                if (event.touches.length < 2) {
                    pinch.current = null;
                }
            };
            const handleWheel = (event: WheelEvent) => {
                if (event.deltaY === 0) {
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                const delta =
                    event.deltaMode === WHEEL_DELTA_LINE
                        ? event.deltaY * 16
                        : event.deltaMode === WHEEL_DELTA_PAGE
                          ? event.deltaY * stage.clientHeight
                          : event.deltaY;
                if (Math.sign(delta) !== Math.sign(wheelDelta.current)) {
                    wheelDelta.current = 0;
                }
                wheelDelta.current += delta;
                if (Math.abs(wheelDelta.current) < WHEEL_ZOOM_THRESHOLD) {
                    return;
                }
                if (wheelDelta.current < 0) {
                    zoomIn();
                } else {
                    zoomOut();
                }
                wheelDelta.current = 0;
            };
            stage.addEventListener("touchstart", handleTouch, {
                passive: false,
            });
            stage.addEventListener("touchmove", handleTouch, {
                passive: false,
            });
            stage.addEventListener("touchend", endTouch, { passive: false });
            stage.addEventListener("touchcancel", endTouch, { passive: false });
            stage.addEventListener("wheel", handleWheel, { passive: false });
            return () => {
                stageRef.current = null;
                stage.removeEventListener("touchstart", handleTouch);
                stage.removeEventListener("touchmove", handleTouch);
                stage.removeEventListener("touchend", endTouch);
                stage.removeEventListener("touchcancel", endTouch);
                stage.removeEventListener("wheel", handleWheel);
            };
        },
        [setZoom, zoomIn, zoomOut],
    );

    if (!image) {
        return null;
    }
    return (
        <Modal
            dialog={dialog}
            initialFocus={false}
            finalFocus={() => state.returnFocus}
            className="image-lightbox"
            aria-label="Image preview"
            onKeyDownCapture={(event) => {
                const key = event.key.toLowerCase();
                if (key === "escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    dialog.close();
                    return;
                }
                if (event.metaKey || event.ctrlKey || event.altKey) {
                    return;
                }
                switch (key) {
                    case "arrowleft":
                    case "k":
                        if (multiple) {
                            showImage(index - 1);
                        }
                        break;
                    case "arrowright":
                    case "j":
                        if (multiple) {
                            showImage(index + 1);
                        }
                        break;
                    case "+":
                    case "=":
                        zoomIn();
                        break;
                    case "-":
                        zoomOut();
                        break;
                    case "0":
                        resetView();
                        break;
                    default:
                        return;
                }
                event.preventDefault();
                event.stopPropagation();
            }}
            onClick={(event) => {
                if (
                    event.target === event.currentTarget ||
                    event.target === stageRef.current ||
                    event.target === imageRef.current
                ) {
                    dialog.close();
                }
            }}
        >
            <button
                ref={dialog.isOpen ? focusCloseButton : null}
                className="image-lightbox-close"
                type="button"
                onClick={dialog.close}
                aria-label="Close image viewer"
                title="Close (Esc)"
                aria-keyshortcuts="Escape"
            >
                <X aria-hidden="true" size={22} />
            </button>
            <div ref={attachStage} className="image-lightbox-stage">
                <PreviewPhoto key={index} ref={imageRef} image={image} />
            </div>
        </Modal>
    );
}

function PreviewPhoto({
    image,
    ref,
}: {
    image: ImageLightboxItem;
    ref: Ref<HTMLImageElement>;
}) {
    const [state, setState] = useState<
        | { status: "loading" | "loaded" }
        | { status: "error"; url: string | null }
    >({ status: "loading" });
    if (state.status === "error") {
        return (
            <div className="image-lightbox-error" role="alert">
                <strong>Image unavailable</strong>
                <span>The source may no longer be available.</span>
                {state.url ? (
                    <a
                        href={state.url}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        Try the original image
                        <ExternalLink aria-hidden="true" size={15} />
                    </a>
                ) : null}
            </div>
        );
    }
    const loading = state.status === "loading";
    return (
        <>
            {loading ? (
                <div className="sr-only" role="status">
                    Loading image…
                </div>
            ) : null}
            <picture>
                {image.sources?.map((source) => (
                    <source
                        key={`${source.media} ${source.type} ${source.srcSet}`}
                        {...source}
                    />
                ))}
                <img
                    referrerPolicy="no-referrer"
                    ref={ref}
                    className="is-fit"
                    data-loading={loading ? "true" : undefined}
                    sizes={image.sizes || undefined}
                    srcSet={image.srcSet || undefined}
                    src={image.src || undefined}
                    alt={image.alt}
                    draggable={false}
                    onLoad={() => setState({ status: "loaded" })}
                    onError={(event) =>
                        setState({
                            status: "error",
                            url:
                                parseHttpUrl(
                                    event.currentTarget.currentSrc || image.src,
                                    window.location.href,
                                )?.href ?? null,
                        })
                    }
                />
            </picture>
        </>
    );
}
