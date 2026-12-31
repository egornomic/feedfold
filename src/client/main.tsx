import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "./fonts/plex.css";
import { assert } from "../shared/assert";
import { App, startSession } from "./app/app";
import { ApplicationBoundary } from "./app/application-boundary";
import { onPageSwap, skipTransition } from "./features/landing/entry-motion";
import { isDesktopApp } from "./platform/desktop";
import { registerUpdates } from "./platform/updates";
import "./styles/base.css";
import "./ui/overlays.css";

if (import.meta.env.PROD && !isDesktopApp() && "serviceWorker" in navigator) {
    // Registration must not depend on the reader mounting successfully.
    void registerUpdates().catch((error) =>
        console.error("Could not register feedfold updates.", error),
    );
}

const root = document.getElementById("root");
assert(root, "The feedfold root element is missing.");
const StressApp = import.meta.env.DEV
    ? (await import("../demo/development/app")).StressApp
    : null;
const application = StressApp ? (
    <StressApp />
) : (
    <App initialClient={startSession()} />
);

const POINTER_MOVE_THRESHOLD = 4;
let lastMousePosition: { x: number; y: number } | null = null;

function onInput(event: KeyboardEvent | PointerEvent) {
    // Show the live controls as soon as the reader receives input.
    skipTransition();
    document.documentElement.dataset.inputModality =
        event.type === "keydown" ? "keyboard" : "pointer";
}

window.addEventListener("pageswap", onPageSwap);
window.addEventListener("keydown", onInput, { capture: true });
window.addEventListener("pointerdown", onInput, { capture: true });
window.addEventListener(
    "pointermove",
    (event) => {
        if (event.pointerType !== "mouse") {
            return;
        }
        const previousPosition = lastMousePosition;
        const deltaX = previousPosition
            ? event.clientX - previousPosition.x
            : event.movementX;
        const deltaY = previousPosition
            ? event.clientY - previousPosition.y
            : event.movementY;
        lastMousePosition = { x: event.clientX, y: event.clientY };
        if (
            document.documentElement.dataset.inputModality === "keyboard" &&
            Math.hypot(deltaX, deltaY) >= POINTER_MOVE_THRESHOLD
        ) {
            document.documentElement.dataset.inputModality = "pointer";
        }
    },
    { capture: true, passive: true },
);

createRoot(root).render(
    <StrictMode>
        <ApplicationBoundary>
            <Suspense fallback={null}>{application}</Suspense>
        </ApplicationBoundary>
    </StrictMode>,
);
