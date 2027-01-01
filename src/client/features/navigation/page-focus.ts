import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { appRoutePath } from "../../../shared/app-routes";
import { useInterfaceState } from "../../session/provider";
import { interactionMotionIsInstant } from "../../ui/motion";
import { useMediaQuery } from "../../ui/use-media-query";
import type { AppRouteController } from "./route";

// Browser Find only sees the rows currently mounted in a virtual list.
export function useFindShortcut(onFind: (() => void) | null) {
    const navOpen = useInterfaceState((state) => state.navOpen);
    useEffect(() => {
        if (!onFind || navOpen) {
            return;
        }
        const find = (event: KeyboardEvent) => {
            if (
                (event.metaKey || event.ctrlKey) &&
                event.key.toLowerCase() === "f" &&
                !event.defaultPrevented &&
                !event.shiftKey &&
                !event.altKey &&
                !(
                    event.target instanceof Element &&
                    event.target.closest('[role="dialog"], [role="menu"]')
                )
            ) {
                event.preventDefault();
                onFind();
            }
        };
        window.addEventListener("keydown", find);
        return () => window.removeEventListener("keydown", find);
    }, [navOpen, onFind]);
}

export function usePageFocus(
    { route, current, pending }: AppRouteController,
    loading: boolean,
) {
    const page = route.kind;
    const mainRef = useRef<HTMLElement>(null);
    const compact = useMediaQuery("(max-width: 1020px)");
    const navOpen = useInterfaceState((state) => state.navOpen);
    const setNavOpen = useInterfaceState((state) => state.setNavOpen);
    const drawerOpen = compact && navOpen;
    const location = appRoutePath(current());
    const openedAt = useRef<string | null>(null);

    useLayoutEffect(() => {
        if (
            drawerOpen &&
            (openedAt.current === null || openedAt.current === location)
        ) {
            openedAt.current = location;
            return;
        }
        // Return focus to the trigger only if the reader stayed on the same page.
        if (compact && openedAt.current === location) {
            mainRef.current
                ?.querySelector<HTMLButtonElement>(".menu-button")
                ?.focus({ preventScroll: true });
        }
        openedAt.current = null;
        if (navOpen) {
            setNavOpen(false);
        }
    }, [compact, drawerOpen, location, navOpen, setNavOpen]);

    const [focusQueue, setFocusQueue] = useState(false);
    useLayoutEffect(() => {
        if (focusQueue && !pending && !loading) {
            mainRef.current?.focus();
            setFocusQueue(false);
        }
    }, [focusQueue, loading, pending]);

    const previousPage = useRef<string | null>(null);
    useLayoutEffect(() => {
        if (loading) {
            return;
        }
        const previous = previousPage.current;
        previousPage.current = page;
        if (
            previous !== page &&
            interactionMotionIsInstant() &&
            document.activeElement === document.body &&
            page !== "article"
        ) {
            const main = mainRef.current;
            const selectedTab = main?.querySelector<HTMLButtonElement>(
                '[role="tab"][aria-selected="true"]',
            );
            (selectedTab ?? main)?.focus();
        }
    }, [loading, page]);

    return {
        compact,
        drawerOpen,
        mainRef,
        closeDrawer: () => setNavOpen(false),
        focusAfterJump: () => setFocusQueue(true),
    };
}
