import {
    type Browser,
    type BrowserContext,
    chromium,
    errors as playwrightErrors,
} from "playwright-core";
import type { WebFeedConfig } from "../../../../shared/types.js";
import {
    type PinnedAddress,
    PinnedPublicProxy,
    type PublicAddressResolver,
    PublicNetworkError,
    publicHostname,
    publicHttpUrl,
    publicProxyUrl,
    resolvePublicAddress,
} from "../../../network/public.js";
import type { PublisherPolicy } from "../../../network/publisher.js";
import type { QuotaService } from "../../../quota.js";
import { FeedReadError } from "../error.js";
import type { RankedWebFeedCandidate } from "./dom.js";
import { type RenderTiming, renderPage } from "./render.js";
import { PageRequests } from "./requests.js";

export interface WebFeedBrowserLoaderOptions extends Partial<RenderTiming> {
    allowPrivateNetworks?: boolean;
    browserFactory?: () => Promise<Browser>;
    publicAddressResolver?: PublicAddressResolver;
    quotas?: QuotaService;
}

export function launchWebFeedBrowser(executablePath?: string) {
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
    httpStatus: number | null;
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
    readonly #timing: RenderTiming;
    readonly #customPublicProxy: PinnedPublicProxy | undefined;
    #browserPromise: Promise<Browser> | null = null;
    #closed = false;

    constructor(private readonly options: WebFeedBrowserLoaderOptions) {
        this.#timing = {
            timeoutMs: options.timeoutMs ?? 15_000,
            settleQuietMs: options.settleQuietMs ?? 500,
            settleTimeoutMs: options.settleTimeoutMs ?? 8_000,
        };
        if (options.publicAddressResolver && !options.allowPrivateNetworks) {
            this.#customPublicProxy = new PinnedPublicProxy(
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
        await this.#customPublicProxy?.close();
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
                this.options.browserFactory?.() ?? launchWebFeedBrowser();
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
        return this.#browserPromise;
    }

    async load(
        inputUrl: string,
        expectedConfig: WebFeedConfig | null = null,
        policy?: PublisherPolicy,
    ): Promise<LoadedWebFeedPage> {
        const validate = urlValidator(this.options);
        const url = await validate(inputUrl);
        let context: BrowserContext | null = null;
        let requests: PageRequests | undefined;
        try {
            const browser = await this.#browser();
            context = await browser.newContext({
                acceptDownloads: false,
                javaScriptEnabled: true,
                permissions: [],
                ...(this.options.allowPrivateNetworks
                    ? {}
                    : {
                          proxy: {
                              server: await (this.#customPublicProxy?.url() ??
                                  publicProxyUrl()),
                          },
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
