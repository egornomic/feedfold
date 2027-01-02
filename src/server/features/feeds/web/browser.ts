import { access } from "node:fs/promises";
import {
    type Browser,
    type BrowserContext,
    chromium,
    errors as playwrightErrors,
} from "playwright-core";
import type { WebFeedConfig } from "../../../../shared/api/web-feeds.js";
import { ApplicationApiError } from "../../../errors.js";
import {
    type PinnedAddress,
    type PublicAddressResolver,
    PublicNetworkError,
    publicHostname,
    publicHttpUrl,
    resolvePublicAddress,
} from "../../../network/addresses.js";
import { PinnedPublicProxy } from "../../../network/proxy.js";
import type { PublisherPolicy } from "../../../network/publisher.js";
import type { QuotaService } from "../../../quota.js";
import { FeedReadError } from "../error.js";
import type { RankedWebFeedCandidate } from "./dom.js";
import { type RenderTiming, renderPage } from "./render.js";
import { PageRequests } from "./requests.js";

export interface WebFeedBrowserLoaderOptions extends Partial<RenderTiming> {
    allowPrivateNetworks?: boolean;
    executablePath?: string;
    browserFactory?: () => Promise<Browser>;
    publicAddressResolver?: PublicAddressResolver;
    quotas?: QuotaService;
}

async function launchWebFeedBrowser(executablePath?: string) {
    // Playwright leaves a temporary profile behind when the packaged browser is missing.
    if (executablePath) {
        await access(executablePath);
    }
    return chromium.launch({
        ...(executablePath ? { executablePath } : {}),
        args: ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
        headless: true,
        chromiumSandbox: process.platform === "linux",
    });
}

export interface LoadedWebFeedPage {
    html: string;
    pageUrl: string;
    title: string;
    httpStatus: number;
    domContentLoaded: boolean;
    contentError: FeedReadError | null;
}

function urlValidator({
    allowPrivateNetworks,
    publicAddressResolver = resolvePublicAddress,
}: WebFeedBrowserLoaderOptions) {
    const cache = new Map<string, Promise<PinnedAddress>>();
    return async (value: string) => {
        try {
            const url = publicHttpUrl(value);
            if (!allowPrivateNetworks) {
                const hostname = publicHostname(url.hostname);
                let resolution = cache.get(hostname);
                if (!resolution) {
                    resolution = publicAddressResolver(hostname);
                    cache.set(hostname, resolution);
                }
                await resolution;
            }
            return url.href;
        } catch (error) {
            if (error instanceof PublicNetworkError) {
                throw new FeedReadError(error.message, error.kind, null, {
                    cause: error,
                });
            }
            throw error;
        }
    };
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
    return new FeedReadError(
        "Could not load this page. Check the address, then try again.",
        "network",
        null,
        { cause: error },
    );
}

export class WebFeedBrowserLoader {
    readonly #timing: RenderTiming;
    readonly #proxy: PinnedPublicProxy | undefined;
    #browserPromise: Promise<Browser> | null = null;
    #closed = false;

    constructor(private readonly options: WebFeedBrowserLoaderOptions) {
        this.#timing = {
            timeoutMs: options.timeoutMs ?? 15_000,
            settleQuietMs: options.settleQuietMs ?? 500,
            settleTimeoutMs: options.settleTimeoutMs ?? 8_000,
        };
        if (!options.allowPrivateNetworks) {
            this.#proxy = new PinnedPublicProxy(
                this.#timing.timeoutMs,
                options.publicAddressResolver,
            );
        }
    }

    async close(): Promise<void> {
        this.#closed = true;
        const browserPromise = this.#browserPromise;
        this.#browserPromise = null;
        if (browserPromise !== null) {
            const browser = await browserPromise.catch(() => null);
            await browser?.close().catch(() => undefined);
        }
        await this.#proxy?.close();
    }

    async publicCandidates(candidates: RankedWebFeedCandidate[]) {
        const validate = urlValidator(this.options);
        const accessible = await Promise.all(
            candidates.map(async ({ articleUrls }) => {
                try {
                    await Promise.all(articleUrls.map(validate));
                    return true;
                } catch (error) {
                    if (
                        error instanceof FeedReadError &&
                        error.kind === "inaccessible"
                    ) {
                        return false;
                    }
                    throw error;
                }
            }),
        );
        return candidates.filter((_, index) => accessible[index]);
    }

    async validateArticleUrls(urls: string[]): Promise<void> {
        await Promise.all(urls.map(urlValidator(this.options)));
    }

    async #browser(): Promise<Browser> {
        if (this.#closed) {
            throw new FeedReadError(
                "Web feed loading stopped. Try again.",
                "network",
            );
        }
        if (!this.#browserPromise) {
            const browserPromise =
                this.options.browserFactory?.() ??
                launchWebFeedBrowser(this.options.executablePath);
            this.#browserPromise = browserPromise;
            const clear = () => {
                if (this.#browserPromise === browserPromise) {
                    this.#browserPromise = null;
                }
            };
            void browserPromise.then(
                (browser) => browser.once("disconnected", clear),
                clear,
            );
        }
        try {
            return await this.#browserPromise;
        } catch {
            throw new ApplicationApiError(
                503,
                "Web feed loading is unavailable. Check the server's Chromium setup.",
            );
        }
    }

    async load(
        inputUrl: string,
        expectedConfig: WebFeedConfig | null = null,
        policy?: PublisherPolicy,
    ): Promise<LoadedWebFeedPage> {
        const validate = urlValidator(this.options);
        const url = await validate(inputUrl);
        const browser = await this.#browser();
        let context: BrowserContext | null = null;
        let requests: PageRequests | undefined;
        try {
            context = await browser.newContext({
                acceptDownloads: false,
                javaScriptEnabled: true,
                permissions: [],
                ...(this.#proxy && {
                    proxy: { server: await this.#proxy.url() },
                }),
                serviceWorkers: "block",
                viewport: { width: 900, height: 900 },
            });
            const page = await context.newPage();
            page.on("dialog", (dialog) => void dialog.dismiss());
            page.on("download", (download) => void download.cancel());
            page.on("popup", (popup) => void popup.close());
            requests = new PageRequests(page, {
                quotas: this.options.quotas,
                policy,
                validate,
            });
            await requests.install();
            const rendered = await renderPage(
                page,
                url,
                expectedConfig,
                requests.pendingBinding,
                this.#timing,
            );
            requests.check();
            return { ...rendered, contentError: requests.contentError };
        } catch (error) {
            requests?.check();
            throw browserFailure(error);
        } finally {
            requests?.close();
            await context?.close().catch(() => undefined);
        }
    }
}
