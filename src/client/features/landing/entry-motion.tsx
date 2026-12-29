import { Pause, Play } from "lucide-react";
import {
    createContext,
    useCallback,
    useContext,
    useLayoutEffect,
    useState,
} from "react";
import { assert } from "../../../shared/assert";
import { BrandIdentity } from "../../ui/brand";

export function useEntryMotionState() {
    const [motion, setMotion] = useState<"playing" | "system" | "paused">(() =>
        matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "system"
            : "playing",
    );
    useLayoutEffect(() => {
        const preference = matchMedia("(prefers-reduced-motion: reduce)");
        function follow(event: MediaQueryListEvent) {
            setMotion((current) =>
                current === "paused"
                    ? current
                    : event.matches
                      ? "system"
                      : "playing",
            );
        }
        preference.addEventListener("change", follow);
        return () => preference.removeEventListener("change", follow);
    }, []);
    const toggleMotion = useCallback(
        () =>
            setMotion((current) =>
                current === "playing" ? "paused" : "playing",
            ),
        [],
    );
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
