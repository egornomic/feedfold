import manifest from "../../../package.json" with { type: "json" };
import type { QuotaService } from "../quota.js";
import { readResponseText } from "./response.js";

const USER_AGENT = `feedfold/${manifest.version} (+self-hosted feed reader)`;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export type PublisherFetch = (
    url: string,
    options: RequestInit,
) => Promise<Response>;

export interface PublisherPolicy {
    beforeRequest(url: string, signal: AbortSignal): Promise<void>;
    afterResponse(url: string, status: number, retryAfter: string | null): void;
}

interface PublisherRequest {
    accept: string;
    signal: AbortSignal;
    headers?: Record<string, string>;
}

function readFeed(response: Response) {
    return readResponseText(
        response,
        10 * 1024 * 1024,
        "The source is larger than the 10 MiB feed limit.",
    );
}

export class PublisherClient {
    constructor(
        private readonly fetcher: PublisherFetch,
        private readonly quotas?: QuotaService,
        private readonly policy?: PublisherPolicy,
    ) {}

    withPolicy(policy: PublisherPolicy) {
        return new PublisherClient(this.fetcher, this.quotas, policy);
    }

    // One download occupies one slot until the body ends. Each redirect
    // consumes a request and checks the destination's own polling window.
    async open(url: string, { accept, signal, headers }: PublisherRequest) {
        const release = await this.quotas?.startOutboundRequest(signal);
        try {
            for (let redirects = 0; redirects <= 20; redirects++) {
                signal.throwIfAborted();
                await this.policy?.beforeRequest(url, signal);
                if (redirects) {
                    await this.quotas?.countRedirect(signal);
                }
                const response = await this.fetcher(url, {
                    headers: {
                        Accept: accept,
                        "User-Agent": USER_AGENT,
                        ...headers,
                    },
                    signal,
                    redirect: "manual",
                });
                const address = response.url || url;
                this.policy?.afterResponse(
                    address,
                    response.status,
                    response.headers.get("retry-after"),
                );
                const location = response.headers.get("location");
                if (!REDIRECTS.has(response.status) || !location) {
                    return { response, url: address, release };
                }
                await response.body?.cancel();
                url = new URL(location, address).href;
            }
            throw new Error("The publisher redirected too many times.");
        } catch (error) {
            release?.();
            throw error;
        }
    }

    async read(url: string, options: PublisherRequest, readBody = readFeed) {
        const download = await this.open(url, options);
        const { response } = download;
        try {
            let source = "";
            if (response.ok) {
                source = await readBody(response);
            } else {
                await response.body?.cancel();
            }
            return {
                url: download.url,
                source,
                status: response.status,
                ok: response.ok,
                headers: response.headers,
            };
        } finally {
            download.release?.();
        }
    }
}
