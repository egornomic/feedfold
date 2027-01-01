import { readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, type Rectangle, screen, shell } from "electron";

import { youtubeEmbedRequestHeaders } from "./youtube-player.js";

const DESKTOP_ORIGIN = "feedfold://app";
const APP_URL = `${DESKTOP_ORIGIN}/`;
const developmentUrl = process.env.FEEDFOLD_DESKTOP_DEV_URL;
export const readerUrl = developmentUrl ?? APP_URL;

export function trustedRenderer(url: string): boolean {
    if (url.startsWith(`${DESKTOP_ORIGIN}/`)) {
        return true;
    }
    if (!developmentUrl) {
        return false;
    }
    try {
        return new URL(url).origin === new URL(developmentUrl).origin;
    } catch {
        return false;
    }
}

function openExternalLink(url: string) {
    if (url.startsWith("http://") || url.startsWith("https://")) {
        void shell.openExternal(url);
    }
}

const moduleDirectory = dirname(fileURLToPath(import.meta.url));

const DEFAULT_WINDOW_BOUNDS = { width: 1440, height: 940 };
const MIN_WINDOW_WIDTH = 900;
const MIN_WINDOW_HEIGHT = 620;
const WINDOW_STATE_SAVE_DELAY_MS = 250;

type WindowState = {
    bounds: Rectangle;
    mode: "normal" | "maximized" | "fullscreen";
};

function windowStatePath(): string {
    return join(app.getPath("userData"), "window-state.json");
}

async function readWindowState(): Promise<WindowState | null> {
    try {
        return JSON.parse(
            await readFile(windowStatePath(), "utf8"),
        ) as WindowState;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return null;
        }
        throw error;
    }
}

function restoreWindowBounds(bounds: Rectangle): Rectangle {
    const { workArea } = screen.getDisplayMatching(bounds);
    const width = Math.min(
        Math.max(bounds.width, MIN_WINDOW_WIDTH),
        workArea.width,
    );
    const height = Math.min(
        Math.max(bounds.height, MIN_WINDOW_HEIGHT),
        workArea.height,
    );
    return {
        x: Math.min(
            Math.max(bounds.x, workArea.x),
            workArea.x + workArea.width - width,
        ),
        y: Math.min(
            Math.max(bounds.y, workArea.y),
            workArea.y + workArea.height - height,
        ),
        width,
        height,
    };
}

function trackWindowState(
    window: BrowserWindow,
    initialState: WindowState,
): () => Promise<void> {
    let latestState = initialState;
    let saveTimer: NodeJS.Timeout | null = null;
    let pendingWrite = Promise.resolve();

    const capture = () => {
        const mode = window.isFullScreen()
            ? "fullscreen"
            : window.isMaximized()
              ? "maximized"
              : "normal";
        latestState = {
            bounds: mode === "normal" ? window.getBounds() : latestState.bounds,
            mode,
        };
    };
    const persist = () => {
        const path = windowStatePath();
        const temporaryPath = `${path}.tmp`;
        const contents = `${JSON.stringify(latestState, null, 2)}\n`;
        pendingWrite = pendingWrite.then(async () => {
            await writeFile(temporaryPath, contents, "utf8");
            await rename(temporaryPath, path);
        });
        return pendingWrite;
    };
    const scheduleSave = () => {
        capture();
        if (saveTimer) {
            clearTimeout(saveTimer);
        }
        saveTimer = setTimeout(() => {
            saveTimer = null;
            void persist().catch(() =>
                console.error("feedfold could not save its window state"),
            );
        }, WINDOW_STATE_SAVE_DELAY_MS);
    };

    window.on("move", scheduleSave);
    window.on("resize", scheduleSave);
    window.on("maximize", scheduleSave);
    window.on("unmaximize", scheduleSave);
    window.on("enter-full-screen", scheduleSave);
    window.on("leave-full-screen", scheduleSave);
    window.on("close", scheduleSave);

    return async () => {
        if (!window.isDestroyed()) {
            capture();
        }
        if (saveTimer) {
            clearTimeout(saveTimer);
            saveTimer = null;
        }
        await persist();
    };
}

export async function createReaderWindow(hidden: boolean) {
    const savedState = await readWindowState();
    const window = new BrowserWindow({
        ...(savedState
            ? restoreWindowBounds(savedState.bounds)
            : DEFAULT_WINDOW_BOUNDS),
        minWidth: MIN_WINDOW_WIDTH,
        minHeight: MIN_WINDOW_HEIGHT,
        show: false,
        backgroundColor: "#0e0f0e",
        title: "feedfold",
        webPreferences: {
            preload: join(moduleDirectory, "preload.cjs"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
        openExternalLink(url);
        return { action: "deny" };
    });
    window.webContents.session.webRequest.onBeforeSendHeaders(
        { urls: ["https://www.youtube.com/embed/*"] },
        (details, callback) => {
            callback({
                requestHeaders: youtubeEmbedRequestHeaders(
                    details,
                    window.webContents.id,
                ),
            });
        },
    );
    window.webContents.on("will-navigate", (event, url) => {
        if (trustedRenderer(url)) {
            return;
        }
        event.preventDefault();
        openExternalLink(url);
    });
    const flush = trackWindowState(window, {
        bounds: window.getBounds(),
        mode: savedState?.mode ?? "normal",
    });
    window.once("ready-to-show", () => {
        if (savedState?.mode === "maximized") {
            window.maximize();
        }
        if (savedState?.mode === "fullscreen") {
            window.setFullScreen(true);
        }
        if (!hidden) {
            window.show();
        }
    });
    return { window, flush };
}
