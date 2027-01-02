import { appUrl } from "./app-url";
import { createStore } from "./store";

export const BEFORE_UPDATE = "feedfold:before-update";

const appUpdates = createStore(() => ({ available: false }));

export function reloadForUpdate() {
    window.dispatchEvent(new Event(BEFORE_UPDATE));
    window.location.reload();
}

export function onAppUpdate(listener: () => void) {
    // An update can arrive while the reader is still loading.
    if (appUpdates.getState().available) {
        listener();
    }
    return appUpdates.subscribe(listener);
}

export async function registerUpdates() {
    let controlled = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (controlled) {
            appUpdates.setState({ available: true });
            return;
        }
        // On first install, cache lazy screens requested before the worker took control.
        controlled = true;
        const links = document.querySelectorAll<HTMLLinkElement>(
            'link[rel="modulepreload"], link[rel="stylesheet"]',
        );
        navigator.serviceWorker.controller?.postMessage({
            type: "CACHE_URLS",
            payload: { urlsToCache: Array.from(links, (link) => link.href) },
        });
    });
    const registration = await navigator.serviceWorker.register(
        appUrl("/sw.js"),
        { updateViaCache: "none" },
    );
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && navigator.onLine) {
            void registration
                .update()
                .catch((error) =>
                    console.error(
                        "Could not check for feedfold updates.",
                        error,
                    ),
                );
        }
    });
}
