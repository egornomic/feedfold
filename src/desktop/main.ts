import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
    app,
    type BrowserWindow,
    dialog,
    type IpcMainInvokeEvent,
    ipcMain,
    Menu,
    protocol,
    safeStorage,
} from "electron";
import { chromium } from "playwright-core";
import { ApplicationApiError } from "../server/errors.js";
import { createApplicationRuntime } from "../server/runtime/application-runtime.js";
import { DESKTOP_POLICY } from "../server/service-policy.js";
import {
    DESKTOP_DATA_CHANGED_CHANNEL,
    type DesktopResponse,
} from "../shared/desktop.js";
import { DesktopApi, desktopError } from "./api.js";
import { DesktopCredentialCipher } from "./credential-cipher.js";
import { registerClientProtocol } from "./protocol.js";
import { createReaderWindow, readerUrl, trustedRenderer } from "./window.js";

const PRODUCT_NAME = "feedfold";
const configuredUserDataPath = process.env.FEEDFOLD_DESKTOP_USER_DATA;
const userDataPath = resolve(
    configuredUserDataPath ?? join(app.getPath("appData"), PRODUCT_NAME),
);

// Safe Storage derives its macOS Keychain identity from Electron's internal application name.
app.setName(PRODUCT_NAME);
mkdirSync(userDataPath, { recursive: true });
app.setPath("userData", userDataPath);

protocol.registerSchemesAsPrivileged([
    {
        scheme: "feedfold",
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            corsEnabled: true,
            stream: true,
        },
    },
]);

const smokeTest = process.env.FEEDFOLD_DESKTOP_SMOKE === "1";
function desktopBrowserExecutable(): string {
    return join(
        app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "dist"),
        "browser",
        `chrome-headless-shell-mac-${process.arch}`,
        "chrome-headless-shell",
    );
}

function createDesktopRuntime() {
    const shared = createApplicationRuntime({
        databasePath: resolve(join(app.getPath("userData"), "feedfold.db")),
        servicePolicy: DESKTOP_POLICY,
        credentialCipher:
            !smokeTest && safeStorage.isEncryptionAvailable()
                ? new DesktopCredentialCipher()
                : null,
        webFeed: {
            allowPrivateNetworks:
                smokeTest &&
                process.env.FEEDFOLD_DESKTOP_SMOKE_ALLOW_PRIVATE_NETWORKS ===
                    "1",
            browserFactory: () =>
                chromium.launch({
                    executablePath: desktopBrowserExecutable(),
                    args: [
                        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
                    ],
                    headless: true,
                    chromiumSandbox: process.platform === "linux",
                }),
        },
    });
    const application = new DesktopApi(shared.services);
    const unsubscribe = application.onDataChanged(notifyRendererDataChanged);
    return {
        application,
        start: shared.start,
        async close(): Promise<void> {
            unsubscribe();
            await shared.close();
        },
    };
}

let runtime: ReturnType<typeof createDesktopRuntime> | null = null;
let mainWindow: BrowserWindow | null = null;
let flushWindowState: (() => Promise<void>) | null = null;
let shuttingDown = false;

function trustedIpcSender(event: IpcMainInvokeEvent): boolean {
    const frame = event.senderFrame;
    return (
        mainWindow !== null &&
        event.sender === mainWindow.webContents &&
        frame === event.sender.mainFrame &&
        trustedRenderer(frame?.url ?? "")
    );
}

function notifyRendererDataChanged(): void {
    const window = mainWindow;
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
        return;
    }
    const frame = window.webContents.mainFrame;
    if (frame.isDestroyed() || frame.detached || !trustedRenderer(frame.url)) {
        return;
    }
    frame.send(DESKTOP_DATA_CHANGED_CHANNEL);
}

async function invoke(
    event: IpcMainInvokeEvent,
    request: unknown,
): Promise<DesktopResponse> {
    if (!trustedIpcSender(event)) {
        return desktopError(
            new ApplicationApiError(403, "This request is not allowed."),
        );
    }
    if (!runtime) {
        return desktopError(
            new ApplicationApiError(503, "feedfold is still starting."),
        );
    }
    return runtime.application.invoke(request);
}

async function createWindow(): Promise<void> {
    await flushWindowState?.();
    const { window, flush } = await createReaderWindow(smokeTest);
    mainWindow = window;
    flushWindowState = flush;
    window.on("closed", () => {
        if (mainWindow === window) {
            mainWindow = null;
        }
    });
    await window.loadURL(readerUrl);
}

const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) {
    app.quit();
} else {
    app.on("second-instance", () => {
        if (!mainWindow) {
            void createWindow();
            return;
        }
        if (mainWindow.isMinimized()) {
            mainWindow.restore();
        }
        mainWindow.show();
        mainWindow.focus();
    });
    app.on("activate", () => {
        if (!mainWindow) {
            void createWindow();
        }
    });
    app.on("window-all-closed", () => {
        if (process.platform !== "darwin") {
            app.quit();
        }
    });
    app.on("before-quit", (event) => {
        if (shuttingDown || !runtime) {
            return;
        }
        event.preventDefault();
        shuttingDown = true;
        const closing = runtime;
        runtime = null;
        void Promise.all([
            closing.close(),
            flushWindowState?.() ?? Promise.resolve(),
        ])
            .catch(() => console.error("feedfold desktop shutdown failed"))
            .finally(() => app.quit());
    });
    app.whenReady()
        .then(async () => {
            runtime = createDesktopRuntime();
            runtime.start();
            ipcMain.handle("feedfold:invoke", invoke);
            ipcMain.handle("feedfold:export-opml", async (event) => {
                const response = await invoke(event, {
                    operation: "exportOpml",
                });
                if (!response.ok || typeof response.value !== "string") {
                    return response;
                }
                const options = {
                    title: "Export subscriptions",
                    defaultPath: "feedfold-subscriptions.opml",
                    filters: [{ name: "OPML", extensions: ["opml", "xml"] }],
                };
                const result = mainWindow
                    ? await dialog.showSaveDialog(mainWindow, options)
                    : await dialog.showSaveDialog(options);
                if (!result.canceled && result.filePath) {
                    await writeFile(result.filePath, response.value, "utf8");
                }
                return { ok: true, value: undefined } satisfies DesktopResponse;
            });
            registerClientProtocol(() => runtime?.application);
            app.setAboutPanelOptions({ applicationName: PRODUCT_NAME });
            Menu.setApplicationMenu(
                Menu.buildFromTemplate([
                    {
                        label: PRODUCT_NAME,
                        submenu: [
                            { label: `About ${PRODUCT_NAME}`, role: "about" },
                            { type: "separator" },
                            { label: `Hide ${PRODUCT_NAME}`, role: "hide" },
                            { role: "hideOthers" },
                            { role: "unhide" },
                            { type: "separator" },
                            { label: `Quit ${PRODUCT_NAME}`, role: "quit" },
                        ],
                    },
                    { role: "editMenu" },
                    { role: "viewMenu" },
                    { role: "windowMenu" },
                ]),
            );
            await createWindow();
        })
        .catch((error) => {
            console.error("feedfold desktop startup failed");
            dialog.showErrorBox(
                "feedfold could not start",
                error instanceof Error ? error.message : String(error),
            );
            app.exit(1);
        });
}
