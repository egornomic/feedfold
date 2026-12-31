/// <reference lib="webworker" />
import { clientsClaim, type WorkboxPlugin } from "workbox-core";
import { ExpirationPlugin } from "workbox-expiration";
import { createHandlerBoundToURL, precacheAndRoute } from "workbox-precaching";
import { registerRoute } from "workbox-routing";
import { CacheFirst } from "workbox-strategies";
import { ACCOUNT_PATHS, matchAppRoute } from "../shared/app-routes";

declare const self: ServiceWorkerGlobalScope;
declare const __PRECACHE__: { url: string; revision: string | null }[];
const scope = new URL(self.registration.scope).pathname;

precacheAndRoute(__PRECACHE__);
registerRoute(
    ({ request, sameOrigin, url }) =>
        sameOrigin &&
        request.mode === "navigate" &&
        (ACCOUNT_PATHS.includes(url.pathname) ||
            !!matchAppRoute(url.pathname, url.search, scope)),
    createHandlerBoundToURL(`${scope}index.html`),
);
registerRoute(
    ({ url, sameOrigin }) =>
        sameOrigin &&
        url.pathname.startsWith(`${scope}assets/`) &&
        /-[\w-]{8}\.\w+$/.test(url.pathname),
    new CacheFirst({
        cacheName: `feedfold${scope.slice(0, -1)}-assets`,
        plugins: [
            new ExpirationPlugin({
                maxEntries: 100,
                maxAgeSeconds: 31_536_000,
            }) as WorkboxPlugin,
        ],
    }),
);
// Serve the new build on the next navigation. Each tab decides when to reload.
void self.skipWaiting();
clientsClaim();
