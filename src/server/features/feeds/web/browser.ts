import { randomBytes } from "node:crypto";
import {
    type Browser,
    type BrowserContext,
    chromium,
    type Page,
    errors as playwrightErrors,
    type Request,
} from "playwright-core";
import type { WebFeedConfig } from "../../../../shared/types.js";
import { singleLine } from "../../../content/text.js";
import {
    type PinnedAddress,
    PinnedPublicProxy,
    PublicNetworkError,
    publicProxyUrl,
    resolvePublicAddress,
} from "../../../network/public.js";
import { QuotaExceededError, type QuotaService } from "../../../quota.js";
import { FeedReadError } from "../error.js";
import {
    FeedRequestDeferred,
    type FeedRequestPolicy,
} from "../polling-policy.js";
import { capturePage } from "./capture.js";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_SETTLE_QUIET_MS = 500;
const DEFAULT_SETTLE_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_DOCUMENT_BYTES = 5 * 1_024 * 1_024;
const DEFAULT_MAX_RESOURCE_BYTES = 32 * 1_024 * 1_024;
const DEFAULT_MAX_ELEMENTS = 50_000;
const DEFAULT_MAX_REQUESTS = 300;
const CONTENT_REQUEST_TYPES = new Set(["fetch", "script", "xhr"]);

type HostValidationCache = Map<string, Promise<void>>;

export interface WebFeedBrowserLoaderOptions {
    allowPrivateNetworks?: boolean;
    browserFactory?: () => Promise<Browser>;
    publicAddressResolver?: (hostname: string) => Promise<PinnedAddress>;
    timeoutMs?: number;
    settleQuietMs?: number;
    settleTimeoutMs?: number;
    maxDocumentBytes?: number;
    maxResourceBytes?: number;
    maxElements?: number;
    maxRequests?: number;
    quotas?: QuotaService;
}

export interface LoadedWebFeedPage {
    html: string;
    pageUrl: string;
    title: string;
    httpStatus: number | null;
    domContentLoaded: boolean;
    contentRequestFailure: ContentRequestFailure | null;
}

interface ContentRequestFailure {
    kind: "http" | "network";
    httpStatus: number | null;
}

function finitePositive(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value > 0
        ? value
        : fallback;
}

function pageUrl(value: string): URL {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new FeedReadError(
            "Enter a valid public page URL.",
            "inaccessible",
        );
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new FeedReadError(
            "Enter a public URL that begins with http:// or https://.",
            "inaccessible",
        );
    }
    if (url.username || url.password) {
        throw new FeedReadError(
            "Remove the username and password from this URL. Web feeds only support public pages.",
            "inaccessible",
        );
    }
    return url;
}

async function assertPublicPageUrl(
    value: string,
    allowPrivateNetworks: boolean,
    cache: HostValidationCache,
    addressResolver: (hostname: string) => Promise<PinnedAddress>,
): Promise<void> {
    const url = pageUrl(value);
    if (allowPrivateNetworks) {
        return;
    }
    const hostname = url.hostname
        .replace(/^\[|\]$/g, "")
        .toLowerCase()
        .replace(/\.$/, "");
    let validation = cache.get(hostname);
    if (!validation) {
        validation = addressResolver(hostname)
            .then(() => undefined)
            .catch((error: unknown) => {
                if (error instanceof PublicNetworkError) {
                    throw new FeedReadError(error.message, error.kind);
                }
                throw error;
            });
        cache.set(hostname, validation);
    }
    await validation;
}

async function readPageText(page: Page, status: number) {
    const { title, excerpt, hasText } = await page.evaluate(() => {
        // biome-ignore lint/performance/useDomNodeTextContent: Only visible text can indicate a challenge or readable content.
        const text = document.body?.innerText ?? "";
        return {
            title: document.title,
            excerpt: text.slice(0, 50_000),
            hasText: !!text.trim(),
        };
    });
    const pageText = `${title}\n${excerpt}`.toLowerCase();
    const challenges = [
        "verify you are human",
        "checking your browser",
        "complete the security check",
    ];
    if (challenges.some((phrase) => pageText.includes(phrase))) {
        throw new FeedReadError(
            "This page requires a CAPTCHA or bot check that " +
                "feedfold cannot complete. Choose another page.",
            "access_blocked",
            status,
        );
    }
    return {
        title:
            singleLine(title) ||
            new URL(page.url()).hostname.replace(/^www\./, ""),
        hasText,
    };
}

export function webFeedContentRequestError(
    loaded: LoadedWebFeedPage,
): FeedReadError | null {
    const failure = loaded.contentRequestFailure;
    if (!failure) {
        return null;
    }
    if (failure.kind === "http" && failure.httpStatus !== null) {
        return new FeedReadError(
            "This page could not finish loading its entries because one " +
                `request returned HTTP ${failure.httpStatus}. Try again.`,
            "http",
            failure.httpStatus,
        );
    }
    return new FeedReadError(
        "This page could not finish loading its entries because one request failed. Try again.",
        "network",
    );
}

function browserFailure(error: unknown): FeedReadError {
    if (error instanceof FeedReadError) {
        return error;
    }
    if (error instanceof playwrightErrors.TimeoutError) {
        return new FeedReadError(
            "This page took too long to load. Try again.",
            "timeout",
            null,
            {
                cause: error,
            },
        );
    }
    const message =
        error instanceof Error ? error.message : "Unknown browser error";
    if (
        /executable doesn't exist|browser.*not found|failed to launch/i.test(
            message,
        )
    ) {
        return new FeedReadError(
            "This feedfold server cannot load JavaScript pages. Check the server's Chromium setup.",
            "unsupported_content",
            null,
            { cause: error },
        );
    }
    return new FeedReadError(
        "Could not load this page. Check the address, then try again.",
        "network",
        null,
        { cause: error },
    );
}

export class WebFeedBrowserLoader {
    readonly #allowPrivateNetworks: boolean;
    readonly #addressResolver: (hostname: string) => Promise<PinnedAddress>;
    readonly #browserFactory: () => Promise<Browser>;
    readonly #usesSharedPublicProxy: boolean;
    readonly #timeoutMs: number;
    readonly #settleQuietMs: number;
    readonly #settleTimeoutMs: number;
    readonly #maxDocumentBytes: number;
    readonly #maxResourceBytes: number;
    readonly #maxElements: number;
    readonly #maxRequests: number;
    readonly #quotas: QuotaService | undefined;
    #browserPromise: Promise<Browser> | null = null;
    #customPublicProxy: PinnedPublicProxy | null = null;
    #closed = false;

    constructor(options: WebFeedBrowserLoaderOptions = {}) {
        this.#allowPrivateNetworks = options.allowPrivateNetworks ?? false;
        this.#addressResolver =
            options.publicAddressResolver ?? resolvePublicAddress;
        this.#usesSharedPublicProxy =
            options.publicAddressResolver === undefined;
        this.#browserFactory =
            options.browserFactory ??
            (() =>
                chromium.launch({
                    args: [
                        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
                    ],
                    headless: true,
                    chromiumSandbox: process.platform === "linux",
                }));
        this.#timeoutMs = finitePositive(options.timeoutMs, DEFAULT_TIMEOUT_MS);
        this.#settleQuietMs = finitePositive(
            options.settleQuietMs,
            DEFAULT_SETTLE_QUIET_MS,
        );
        this.#settleTimeoutMs = finitePositive(
            options.settleTimeoutMs,
            DEFAULT_SETTLE_TIMEOUT_MS,
        );
        this.#maxDocumentBytes = finitePositive(
            options.maxDocumentBytes,
            DEFAULT_MAX_DOCUMENT_BYTES,
        );
        this.#maxResourceBytes = finitePositive(
            options.maxResourceBytes,
            DEFAULT_MAX_RESOURCE_BYTES,
        );
        this.#maxElements = finitePositive(
            options.maxElements,
            DEFAULT_MAX_ELEMENTS,
        );
        this.#maxRequests = finitePositive(
            options.maxRequests,
            DEFAULT_MAX_REQUESTS,
        );
        this.#quotas = options.quotas;
    }

    async close(): Promise<void> {
        this.#closed = true;
        const browserPromise = this.#browserPromise;
        this.#browserPromise = null;
        if (browserPromise !== null) {
            const browser = await browserPromise.catch(() => null);
            await browser?.close().catch(() => undefined);
        }
        await this.#customPublicProxy?.close();
        this.#customPublicProxy = null;
    }

    async publicCandidates<T extends { articleUrls: string[] }>(
        candidates: T[],
    ): Promise<T[]> {
        if (this.#allowPrivateNetworks) {
            return candidates;
        }
        const cache: HostValidationCache = new Map();
        const accessible = await Promise.all(
            candidates.map((candidate) =>
                this.#validateUrls(candidate.articleUrls, cache).then(
                    () => true,
                    (error: unknown) => {
                        if (
                            error instanceof FeedReadError &&
                            error.kind === "inaccessible"
                        ) {
                            return false;
                        }
                        throw error;
                    },
                ),
            ),
        );
        return candidates.filter((_, index) => accessible[index]);
    }

    async validateArticleUrls(urls: string[]): Promise<void> {
        await this.#validateUrls(urls, new Map());
    }

    async #validateUrls(
        urls: string[],
        cache: HostValidationCache,
    ): Promise<void> {
        await Promise.all(
            urls.map((url) =>
                assertPublicPageUrl(
                    url,
                    this.#allowPrivateNetworks,
                    cache,
                    this.#addressResolver,
                ),
            ),
        );
    }

    async #browser(): Promise<Browser> {
        if (this.#closed) {
            throw new FeedReadError(
                "Web feed loading stopped. Try again.",
                "network",
            );
        }
        if (!this.#browserPromise) {
            const browserPromise = this.#browserFactory();
            this.#browserPromise = browserPromise;
            void browserPromise.then(
                (browser) => {
                    browser.once("disconnected", () => {
                        if (this.#browserPromise === browserPromise) {
                            this.#browserPromise = null;
                        }
                    });
                },
                () => {
                    if (this.#browserPromise === browserPromise) {
                        this.#browserPromise = null;
                    }
                },
            );
        }
        try {
            return await this.#browserPromise;
        } catch (error) {
            throw browserFailure(error);
        }
    }

    async #proxyUrl(): Promise<string> {
        if (this.#usesSharedPublicProxy) {
            return publicProxyUrl();
        }
        this.#customPublicProxy ??= new PinnedPublicProxy(
            this.#timeoutMs,
            this.#addressResolver,
        );
        return this.#customPublicProxy.url();
    }

    async load(
        inputUrl: string,
        expectedConfig: WebFeedConfig | null = null,
        policy?: FeedRequestPolicy,
    ): Promise<LoadedWebFeedPage> {
        const validationCache: HostValidationCache = new Map();
        await assertPublicPageUrl(
            inputUrl,
            this.#allowPrivateNetworks,
            validationCache,
            this.#addressResolver,
        );
        const browser = await this.#browser();
        let context: BrowserContext | null = null;
        let page: Page | null = null;
        let fatalError: Error | null = null;
        let requestCount = 0;
        let declaredResourceBytes = 0;
        let transferredResourceBytes = 0;
        let contentRequestFailure: ContentRequestFailure | null = null;
        const pendingContentRequests = new Set<Request>();
        const requests = new AbortController();
        const outboundRequests = new Map<Request, () => void>();
        const releaseOutbound = (request: Request): void => {
            const release = outboundRequests.get(request);
            outboundRequests.delete(request);
            release?.();
        };
        const pendingRequestBinding = `__feedfoldPending${randomBytes(12).toString("hex")}`;
        try {
            context = await browser.newContext({
                acceptDownloads: false,
                javaScriptEnabled: true,
                permissions: [],
                ...(this.#allowPrivateNetworks
                    ? {}
                    : { proxy: { server: await this.#proxyUrl() } }),
                serviceWorkers: "block",
                viewport: { width: 900, height: 900 },
            });
            page = await context.newPage();
            page.once("close", () => requests.abort());
            await page.exposeFunction(
                pendingRequestBinding,
                () => pendingContentRequests.size,
            );
            page.on("request", (request) => {
                if (CONTENT_REQUEST_TYPES.has(request.resourceType())) {
                    pendingContentRequests.add(request);
                }
            });
            page.on("requestfinished", (request) => {
                pendingContentRequests.delete(request);
                releaseOutbound(request);
            });
            page.on("requestfailed", (request) => {
                releaseOutbound(request);
                if (CONTENT_REQUEST_TYPES.has(request.resourceType())) {
                    pendingContentRequests.delete(request);
                    contentRequestFailure ??= {
                        kind: "network",
                        httpStatus: null,
                    };
                }
            });
            const devtools = await context.newCDPSession(page);
            await devtools.send("Network.enable");
            devtools.on("Network.dataReceived", (event) => {
                transferredResourceBytes += event.dataLength;
                if (
                    transferredResourceBytes > this.#maxResourceBytes &&
                    !fatalError
                ) {
                    fatalError = new FeedReadError(
                        "This page loads too much data to become a " +
                            "reliable web feed. Choose another page.",
                        "unsupported_content",
                    );
                    void page?.close();
                }
            });
            page.on("dialog", (dialog) => void dialog.dismiss());
            page.on("download", (download) => void download.cancel());
            page.on("popup", (popup) => void popup.close());
            page.on("response", (response) => {
                policy?.afterResponse(
                    response.url(),
                    response.status(),
                    response.headers()["retry-after"] ?? null,
                );
                if (
                    CONTENT_REQUEST_TYPES.has(
                        response.request().resourceType(),
                    ) &&
                    response.status() >= 400
                ) {
                    contentRequestFailure ??= {
                        kind: "http",
                        httpStatus: response.status(),
                    };
                }
                const length = Number(response.headers()["content-length"]);
                if (!Number.isFinite(length) || length <= 0) {
                    return;
                }
                declaredResourceBytes += length;
                if (
                    declaredResourceBytes > this.#maxResourceBytes &&
                    !fatalError
                ) {
                    fatalError = new FeedReadError(
                        "This page loads too much data to become a " +
                            "reliable web feed. Choose another page.",
                        "unsupported_content",
                    );
                    void page?.close();
                }
            });
            await context.route("**/*", async (route) => {
                requestCount += 1;
                if (requestCount > this.#maxRequests) {
                    fatalError ??= new FeedReadError(
                        "This page makes too many requests to become a " +
                            "reliable web feed. Choose another page.",
                        "unsupported_content",
                    );
                    await route.abort("blockedbyclient");
                    return;
                }
                const request = route.request();
                if (request.resourceType() === "media") {
                    await route.abort("blockedbyclient");
                    return;
                }
                try {
                    const requestUrl = request.url();
                    if (!/^(?:about|blob|data):/i.test(requestUrl)) {
                        await assertPublicPageUrl(
                            requestUrl,
                            this.#allowPrivateNetworks,
                            validationCache,
                            this.#addressResolver,
                        );
                        const release =
                            await this.#quotas?.startOutboundRequest(
                                requests.signal,
                            );
                        if (release) {
                            outboundRequests.set(request, release);
                        }
                        requests.signal.throwIfAborted();
                        policy?.beforeRequest(requestUrl);
                    }
                    await route.continue();
                } catch (error) {
                    releaseOutbound(request);
                    if (
                        error instanceof QuotaExceededError ||
                        error instanceof FeedRequestDeferred
                    ) {
                        fatalError = error;
                        void page?.close();
                    } else if (
                        request.isNavigationRequest() &&
                        request.frame() === page?.mainFrame()
                    ) {
                        fatalError = browserFailure(error);
                    }
                    await route.abort("blockedbyclient");
                }
            });
            if (policy) {
                // Playwright skips route handlers after redirects. Chromium pauses every hop.
                devtools.on("Fetch.requestPaused", async (event) => {
                    try {
                        if (event.redirectedRequestId) {
                            policy.beforeRequest(event.request.url);
                        }
                        await devtools.send("Fetch.continueRequest", {
                            requestId: event.requestId,
                        });
                    } catch (error) {
                        if (requests.signal.aborted) {
                            return;
                        }
                        fatalError =
                            error instanceof FeedRequestDeferred
                                ? error
                                : browserFailure(error);
                        await devtools.send("Fetch.failRequest", {
                            requestId: event.requestId,
                            errorReason: "BlockedByClient",
                        });
                        await page?.close();
                    }
                });
                await devtools.send("Fetch.enable", {
                    patterns: [{ urlPattern: "*", requestStage: "Request" }],
                });
            }
            await context.routeWebSocket(/.*/, async (socket) => {
                try {
                    const socketUrl = socket
                        .url()
                        .replace(/^ws:/i, "http:")
                        .replace(/^wss:/i, "https:");
                    await assertPublicPageUrl(
                        socketUrl,
                        this.#allowPrivateNetworks,
                        validationCache,
                        this.#addressResolver,
                    );
                    const release = await this.#quotas?.startOutboundRequest(
                        requests.signal,
                    );
                    release?.();
                    requests.signal.throwIfAborted();
                    socket.connectToServer();
                } catch {
                    await socket.close({
                        code: 1008,
                        reason: "Private network connections are blocked",
                    });
                }
            });

            let response: Awaited<ReturnType<Page["goto"]>>;
            try {
                response = await page.goto(pageUrl(inputUrl).toString(), {
                    timeout: this.#timeoutMs,
                    waitUntil: "commit",
                });
            } catch (error) {
                if (fatalError) {
                    throw fatalError;
                }
                throw browserFailure(error);
            }
            if (fatalError) {
                throw fatalError;
            }
            if (!response) {
                throw new FeedReadError(
                    "Could not load this page. Check the address, then try again.",
                    "network",
                );
            }
            const status = response.status();
            if (status === 401 || status === 407) {
                throw new FeedReadError(
                    "This page is not public. Use a page that does not require sign-in.",
                    "inaccessible",
                    status,
                );
            }
            if (status === 403 || status === 429) {
                throw new FeedReadError(
                    "This page blocked automated loading. Choose another page, or try again later.",
                    "access_blocked",
                    status,
                );
            }
            if (status >= 400) {
                throw new FeedReadError(
                    `This page returned HTTP ${status}. Try again later.`,
                    "http",
                    status,
                );
            }
            const headers = response.headers();
            const contentType = headers["content-type"]
                ?.split(";", 1)[0]
                ?.trim()
                .toLowerCase();
            if (
                contentType &&
                contentType !== "text/html" &&
                contentType !== "application/xhtml+xml"
            ) {
                throw new FeedReadError(
                    "This URL does not return an HTML page. Choose a website page instead.",
                    "unsupported_content",
                    status,
                );
            }
            if (/attachment/i.test(headers["content-disposition"] ?? "")) {
                throw new FeedReadError(
                    "This URL starts a download. Choose an HTML page instead.",
                    "unsupported_content",
                    status,
                );
            }
            const declaredDocumentBytes = Number(headers["content-length"]);
            if (
                Number.isFinite(declaredDocumentBytes) &&
                declaredDocumentBytes > this.#maxDocumentBytes
            ) {
                throw new FeedReadError(
                    "This page is too large to become a reliable web feed. Choose another page.",
                    "unsupported_content",
                    status,
                );
            }
            const domContentLoaded = await page
                .waitForLoadState("domcontentloaded", {
                    timeout: Math.min(5_000, this.#timeoutMs),
                })
                .then(
                    () => true,
                    () => false,
                );
            await readPageText(page, status);
            const quietMs = this.#settleQuietMs;
            const timeoutMs = this.#settleTimeoutMs;
            const minimumWaitMs = Math.min(
                timeoutMs,
                Math.max(expectedConfig ? 1_000 : 3_000, quietMs, 250),
            );
            const settled = await page.evaluate(
                ({
                    expectedConfig: config,
                    minimumWaitMs,
                    pendingRequestBinding: binding,
                    quietMs,
                    timeoutMs,
                }) =>
                    new Promise<
                        "ready" | "quiet_missing_selection" | "timeout"
                    >((resolve) => {
                        const root = document.documentElement;
                        if (!root) {
                            resolve("ready");
                            return;
                        }
                        const startedAt = performance.now();
                        let lastMutationAt = startedAt;
                        let repeatedItemsCheckedAt = -1;
                        let repeatedItemsReady = false;
                        const observer = new MutationObserver(() => {
                            lastMutationAt = performance.now();
                        });
                        observer.observe(root, {
                            childList: true,
                            subtree: true,
                            characterData: true,
                        });
                        const timer = setInterval(
                            async () => {
                                const now = performance.now();
                                const quiet = now - lastMutationAt >= quietMs;
                                const pendingRequestCount = Reflect.get(
                                    window,
                                    binding,
                                ) as () => Promise<number>;
                                const pendingRequests =
                                    await pendingRequestCount();
                                if (
                                    config === null &&
                                    pendingRequests > 0 &&
                                    now - startedAt >= minimumWaitMs &&
                                    quiet &&
                                    repeatedItemsCheckedAt !== lastMutationAt
                                ) {
                                    repeatedItemsCheckedAt = lastMutationAt;
                                    for (const parent of document.querySelectorAll(
                                        "body, body *",
                                    )) {
                                        if (
                                            parent.closest(
                                                "nav, header, footer, " +
                                                    'aside, [role="navigatio' +
                                                    'n"], [role="menu"], ' +
                                                    '[aria-hidden="true"], ' +
                                                    "[hidden]",
                                            )
                                        ) {
                                            continue;
                                        }
                                        const counts = new Map<
                                            string,
                                            number
                                        >();
                                        for (const child of parent.children) {
                                            const tag =
                                                child.tagName.toLowerCase();
                                            if (
                                                ![
                                                    "a",
                                                    "article",
                                                    "div",
                                                    "li",
                                                    "section",
                                                    "tr",
                                                ].includes(tag)
                                            ) {
                                                continue;
                                            }
                                            const link = child.matches(
                                                "a[href]",
                                            )
                                                ? child
                                                : child.querySelector(
                                                      "a[href]",
                                                  );
                                            const rawHref =
                                                link?.getAttribute("href");
                                            if (!rawHref) {
                                                continue;
                                            }
                                            try {
                                                const url = new URL(
                                                    rawHref,
                                                    location.href,
                                                );
                                                if (
                                                    url.protocol !== "http:" &&
                                                    url.protocol !== "https:"
                                                ) {
                                                    continue;
                                                }
                                            } catch {
                                                continue;
                                            }
                                            const count =
                                                (counts.get(tag) ?? 0) + 1;
                                            counts.set(tag, count);
                                            if (count >= 2) {
                                                repeatedItemsReady = true;
                                                break;
                                            }
                                        }
                                        if (repeatedItemsReady) {
                                            break;
                                        }
                                    }
                                }
                                let expectedSelectionReady = config === null;
                                if (config) {
                                    try {
                                        let matches = 0;
                                        for (const item of document.querySelectorAll(
                                            config.selectors.item,
                                        )) {
                                            const link =
                                                config.selectors.link ===
                                                ":scope"
                                                    ? item
                                                    : item.querySelector(
                                                          config.selectors.link,
                                                      );
                                            const rawHref =
                                                link?.getAttribute("href") ??
                                                link?.getAttribute("data-href");
                                            if (!rawHref) {
                                                continue;
                                            }
                                            const url = new URL(
                                                rawHref,
                                                location.href,
                                            );
                                            if (
                                                url.protocol !== "http:" &&
                                                url.protocol !== "https:"
                                            ) {
                                                continue;
                                            }
                                            matches += 1;
                                            if (matches >= 1) {
                                                expectedSelectionReady = true;
                                                break;
                                            }
                                        }
                                    } catch {
                                        expectedSelectionReady = false;
                                    }
                                }
                                if (
                                    now - startedAt >= minimumWaitMs &&
                                    quiet &&
                                    expectedSelectionReady &&
                                    (config !== null ||
                                        pendingRequests === 0 ||
                                        repeatedItemsReady)
                                ) {
                                    clearInterval(timer);
                                    observer.disconnect();
                                    resolve("ready");
                                } else if (now - startedAt >= timeoutMs) {
                                    clearInterval(timer);
                                    observer.disconnect();
                                    resolve(
                                        config !== null &&
                                            quiet &&
                                            pendingRequests === 0
                                            ? "quiet_missing_selection"
                                            : "timeout",
                                    );
                                }
                            },
                            Math.min(100, quietMs),
                        );
                    }),
                {
                    expectedConfig,
                    minimumWaitMs,
                    pendingRequestBinding,
                    quietMs,
                    timeoutMs,
                },
            );
            if (settled === "timeout") {
                throw new FeedReadError(
                    "This page's JavaScript did not finish in time. Try again.",
                    "javascript_timeout",
                    status,
                );
            }
            if (fatalError) {
                throw fatalError;
            }
            const { title, hasText } = await readPageText(page, status);
            const { html, hasShadowText } = await capturePage(
                page,
                status,
                this.#maxDocumentBytes,
                this.#maxElements,
            );
            if (!hasText && !hasShadowText) {
                if (!domContentLoaded) {
                    throw new FeedReadError(
                        "This page did not finish loading before feedfold " +
                            "could read it. Try again.",
                        "javascript_timeout",
                        status,
                    );
                }
                throw new FeedReadError(
                    "This page did not contain readable entries. Choose another page.",
                    "unsupported_content",
                    status,
                );
            }
            return {
                html,
                pageUrl: page.url(),
                title,
                httpStatus: status,
                domContentLoaded,
                contentRequestFailure,
            };
        } catch (error) {
            if (fatalError) {
                throw fatalError;
            }
            if (error instanceof QuotaExceededError) {
                throw error;
            }
            throw browserFailure(error);
        } finally {
            requests.abort();
            for (const release of outboundRequests.values()) {
                release();
            }
            outboundRequests.clear();
            await context?.close().catch(() => undefined);
        }
    }
}
