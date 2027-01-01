import { randomBytes } from "node:crypto";
import type {
    Page,
    Request,
    Response,
    Route,
    WebSocketRoute,
} from "playwright-core";
import type { PublisherPolicy } from "../../../network/publisher.js";
import { QuotaExceededError, type QuotaService } from "../../../quota.js";
import { FeedReadError } from "../error.js";
import { FeedRequestDeferred } from "../polling-policy.js";

const MAX_RESOURCE_BYTES = 32 * 1_024 * 1_024;
const MAX_REQUESTS = 300;
const CONTENT_REQUEST_TYPES = new Set(["fetch", "script", "xhr"]);

interface RequestOptions {
    validate: (url: string) => Promise<string>;
    quotas: QuotaService | undefined;
    policy: PublisherPolicy | undefined;
}

export class PageRequests {
    readonly pendingBinding =
        `__feedfoldPending${randomBytes(12).toString("hex")}`;
    readonly #active = new Map<Request, () => void>();
    readonly #pendingContent = new Set<Request>();
    readonly #lifetime = new AbortController();
    #requestCount = 0;
    #transferred = 0;
    #declared = 0;
    #failure: Error | null = null;
    #contentError: FeedReadError | null = null;

    constructor(
        private readonly page: Page,
        private readonly options: RequestOptions,
    ) {}

    get contentError() {
        return this.#contentError;
    }

    check() {
        if (this.#failure) {
            throw this.#failure;
        }
    }

    close() {
        this.#lifetime.abort();
        for (const release of this.#active.values()) {
            release();
        }
        this.#active.clear();
    }

    #stop(error: Error) {
        if (!this.#failure) {
            this.#failure = error;
            void this.page.close();
        }
    }

    #release(key: Request) {
        for (
            let previous = key.redirectedFrom();
            previous;
            previous = previous.redirectedFrom()
        ) {
            key = previous;
        }
        const release = this.#active.get(key);
        this.#active.delete(key);
        release?.();
    }

    #checkBytes() {
        if (Math.max(this.#declared, this.#transferred) > MAX_RESOURCE_BYTES) {
            this.#stop(
                new FeedReadError(
                    "This page loads too much data to become a reliable web feed. Choose another page.",
                    "unsupported_content",
                ),
            );
        }
    }

    #response(response: Response) {
        const headers = response.headers();
        const status = response.status();
        this.options.policy?.afterResponse(
            response.url(),
            status,
            headers["retry-after"] ?? null,
        );
        if (
            status >= 400 &&
            CONTENT_REQUEST_TYPES.has(response.request().resourceType())
        ) {
            this.#contentError ??= new FeedReadError(
                `This page could not finish loading its entries because one request returned HTTP ${status}. Try again.`,
                "http",
                status,
            );
        }
        const length = Number(headers["content-length"]);
        if (Number.isFinite(length) && length > 0) {
            this.#declared += length;
            this.#checkBytes();
        }
    }

    async #begin(url: string, request?: Request) {
        if (++this.#requestCount > MAX_REQUESTS) {
            const error = new FeedReadError(
                "This page makes too many requests to become a reliable web feed. Choose another page.",
                "unsupported_content",
            );
            this.#stop(error);
            throw error;
        }
        if (/^(?:about|blob|data):/i.test(url)) {
            return;
        }
        const { validate, quotas, policy } = this.options;
        await validate(url);
        const { signal } = this.#lifetime;
        if (quotas) {
            if (request) {
                this.#active.set(
                    request,
                    await quotas.startOutboundRequest(signal),
                );
            } else {
                // A redirect uses the original request's slot, but visits a new URL.
                quotas.countOutboundRequest();
            }
        }
        signal.throwIfAborted();
        policy?.beforeRequest(url);
    }

    async #route(route: Route) {
        const request = route.request();
        if (request.resourceType() === "media") {
            await route.abort("blockedbyclient");
            return;
        }
        try {
            await this.#begin(request.url(), request);
            await route.continue();
        } catch (error) {
            this.#release(request);
            if (
                error instanceof QuotaExceededError ||
                error instanceof FeedRequestDeferred ||
                (error instanceof FeedReadError &&
                    request.isNavigationRequest() &&
                    request.frame() === this.page.mainFrame())
            ) {
                this.#stop(error);
            }
            await route.abort("blockedbyclient");
        }
    }

    async #socket(socket: WebSocketRoute) {
        const url = socket
            .url()
            .replace(/^ws:/i, "http:")
            .replace(/^wss:/i, "https:");
        try {
            await this.options.validate(url);
            const { signal } = this.#lifetime;
            const release =
                await this.options.quotas?.startOutboundRequest(signal);
            release?.();
            signal.throwIfAborted();
            socket.connectToServer();
        } catch (error) {
            if (error instanceof QuotaExceededError) {
                this.#stop(error);
            }
            await socket.close({ code: 1008, reason: "Connection blocked" });
        }
    }

    async install() {
        const page = this.page;
        const context = page.context();
        page.once("close", () => this.close());
        await page.exposeFunction(
            this.pendingBinding,
            () => this.#pendingContent.size,
        );
        page.on("request", (request) => {
            if (CONTENT_REQUEST_TYPES.has(request.resourceType())) {
                this.#pendingContent.add(request);
            }
        });
        page.on("requestfinished", async (request) => {
            this.#pendingContent.delete(request);
            const status = request.existingResponse()?.status();
            if (status && status >= 300 && status < 400) {
                // Playwright attaches the redirect target after requestfinished.
                // Closing the page during a redirect also ends the chain.
                await request.response().catch(() => null);
                if (request.redirectedTo()) {
                    return;
                }
            }
            this.#release(request);
        });
        page.on("requestfailed", (request) => {
            this.#release(request);
            if (this.#pendingContent.delete(request)) {
                this.#contentError ??= new FeedReadError(
                    "This page could not finish loading its entries because one request failed. Try again.",
                    "network",
                );
            }
        });
        page.on("response", (response) => this.#response(response));
        await context.route("**/*", (route) => this.#route(route));
        await context.routeWebSocket(/.*/, (socket) => this.#socket(socket));

        const network = await context.newCDPSession(page);
        await network.send("Network.enable");
        network.on("Network.dataReceived", ({ dataLength }) => {
            this.#transferred += dataLength;
            this.#checkBytes();
        });
        // Playwright routes only the first URL. Pause each redirect before it
        // reaches the publisher so it uses the same quota and cooldown checks.
        network.on("Fetch.requestPaused", async (event) => {
            const { requestId, redirectedRequestId } = event;
            try {
                if (redirectedRequestId) {
                    await this.#begin(event.request.url);
                }
                await network.send("Fetch.continueRequest", { requestId });
            } catch (error) {
                if (!this.#lifetime.signal.aborted) {
                    this.#stop(
                        error instanceof Error
                            ? error
                            : new Error(String(error)),
                    );
                }
            }
        });
        await network.send("Fetch.enable", {
            patterns: [{ urlPattern: "*", requestStage: "Request" }],
        });
    }
}
