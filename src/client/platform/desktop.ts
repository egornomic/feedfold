import type { FeedfoldDesktopBridge } from "../../shared/desktop.js";

declare global {
    interface Window {
        feedfoldDesktop?: FeedfoldDesktopBridge;
    }
}

export const desktopBridge = globalThis.window?.feedfoldDesktop;
export const isDesktopApp = desktopBridge !== undefined;
