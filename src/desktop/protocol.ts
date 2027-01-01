import { readFile } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { app, net, protocol } from "electron";
import { appCsp, snapshotCsp } from "../shared/content-security.js";
import type { DesktopApi } from "./api.js";

const contentTypes: Record<string, string> = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
};

function htmlResponse(body: string, csp: string): Response {
    return new Response(body, {
        headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": csp,
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
        },
    });
}

async function applicationResource(
    pathname: string,
    request: Request,
    application: DesktopApi | undefined,
): Promise<Response | null> {
    if (!application) {
        return new Response("feedfold is still starting", { status: 503 });
    }
    const snapshotId = pathname.match(
        /^\/api\/web-feed-snapshots\/([^/]+)$/,
    )?.[1];
    if (snapshotId) {
        try {
            return htmlResponse(
                application.snapshot(decodeURIComponent(snapshotId)),
                snapshotCsp,
            );
        } catch {
            return new Response("This page preview has expired.", {
                status: 404,
            });
        }
    }
    const telegramPreviewMatch = pathname.match(
        /^\/api\/articles\/(\d+)\/telegram-media-preview$/,
    );
    if (telegramPreviewMatch) {
        try {
            const url = await application.telegramPreviewUrl(
                Number(telegramPreviewMatch[1]),
            );
            return net.fetch(url, { headers: request.headers });
        } catch {
            return new Response("Telegram media was not found.", {
                status: 404,
            });
        }
    }
    return null;
}

function safeClientPath(clientRoot: string, pathname: string): string | null {
    const relativePath = pathname.replace(/^\/+/, "") || "index.html";
    const candidate = join(clientRoot, relativePath);
    const outside = relative(clientRoot, candidate);
    if (outside.startsWith("..") || outside.includes(`..${sep}`)) {
        return null;
    }
    return candidate;
}

export function registerClientProtocol(
    getApplication: () => DesktopApi | undefined,
) {
    const clientRoot = join(app.getAppPath(), "dist", "client");
    protocol.handle("feedfold", async (request) => {
        try {
            const url = new URL(request.url);
            if (url.host !== "app") {
                return new Response("Not found", { status: 404 });
            }
            const resource = await applicationResource(
                url.pathname,
                request,
                getApplication(),
            );
            if (resource) {
                return resource;
            }

            const requestedPath = safeClientPath(
                clientRoot,
                decodeURIComponent(url.pathname),
            );
            if (!requestedPath) {
                return new Response("Not found", { status: 404 });
            }
            let path = requestedPath;
            try {
                const body = await readFile(path);
                return new Response(body, {
                    headers: {
                        "Content-Type":
                            contentTypes[extname(path)] ??
                            "application/octet-stream",
                        "Content-Security-Policy": appCsp,
                        "X-Content-Type-Options": "nosniff",
                    },
                });
            } catch {
                if (extname(path)) {
                    return new Response("Not found", { status: 404 });
                }
                path = join(clientRoot, "index.html");
                return htmlResponse(await readFile(path, "utf8"), appCsp);
            }
        } catch {
            console.error("feedfold desktop resource request failed");
            return new Response("Could not load feedfold", {
                status: 500,
            });
        }
    });
}
