import { Pause, Play } from "lucide-react";
import {
    createContext,
    type MouseEvent,
    useContext,
    useLayoutEffect,
    useState,
} from "react";
import { flushSync } from "react-dom";
import { assert } from "../../../shared/assert";
import { BrandIdentity } from "../../ui/brand";
import { interactionMotionIsInstant } from "../../ui/motion";

export const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

export function focusOnKeyboard(element: HTMLElement | null) {
    if (interactionMotionIsInstant()) {
        element?.focus({ preventScroll: true });
    }
}

function canAnimateEntry() {
    return (
        !interactionMotionIsInstant() &&
        !reducedMotion.matches &&
        !!document.querySelector('.entry[data-paused="false"]')
    );
}

// Entry links open a separate document. Remember the activation, since moving
// the pointer while the response is pending can change the input modality.
let entryDestination: string | undefined;

export function onEntryClick({ target, detail }: MouseEvent) {
    const link = target instanceof Element && target.closest("a");
    entryDestination =
        link && detail > 0 && canAnimateEntry() ? link.href : undefined;
}

export function skipTransition(transition = document.activeViewTransition) {
    if (!transition) {
        return;
    }
    // Cancelling before the first frame rejects ready. The page update still runs.
    transition.skipTransition();
    void transition.ready.catch((error) => {
        if (error.name !== "AbortError") {
            throw error;
        }
    });
}

export function onPageSwap({ activation, viewTransition }: PageSwapEvent) {
    if (
        !entryDestination ||
        activation?.entry.url !== entryDestination ||
        !canAnimateEntry()
    ) {
        skipTransition(viewTransition);
    }
    entryDestination = undefined;
}

export async function enterReader(open: () => void, keyboard = false) {
    if (keyboard || !canAnimateEntry() || !document.startViewTransition) {
        open();
        return;
    }
    // Commit the session in the snapshot callback. Data loads independently.
    await document.startViewTransition(() => flushSync(open))
        .updateCallbackDone;
}

export function useEntryMotionState() {
    const [motion, setMotion] = useState<"playing" | "system" | "paused">(() =>
        reducedMotion.matches ? "system" : "playing",
    );
    useLayoutEffect(() => {
        function follow(event: MediaQueryListEvent) {
            const next = event.matches ? "system" : "playing";
            setMotion((current) => (current === "paused" ? current : next));
        }
        reducedMotion.addEventListener("change", follow);
        return () => reducedMotion.removeEventListener("change", follow);
    }, []);
    function toggleMotion() {
        setMotion((current) => (current === "playing" ? "paused" : "playing"));
    }
    return { paused: motion !== "playing", toggleMotion };
}

export const EntryMotion = createContext<ReturnType<
    typeof useEntryMotionState
> | null>(null);

export function useEntryMotion() {
    const motion = useContext(EntryMotion);
    assert(motion, "Entry motion requires the landing page");
    return motion;
}

export function MotionControl() {
    const { paused, toggleMotion } = useEntryMotion();
    const label = paused ? "Resume motion" : "Pause motion";
    const Icon = paused ? Play : Pause;
    return (
        <button
            className="entry-motion"
            type="button"
            data-tooltip={label}
            aria-label={label}
            onClick={toggleMotion}
        >
            <Icon size={18} aria-hidden="true" />
        </button>
    );
}

export function AccountBrand() {
    return (
        <div className="account-brand">
            <BrandIdentity />
            <MotionControl />
        </div>
    );
}
