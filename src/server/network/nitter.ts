import { NITTER_HOSTS, xTimeline } from "../../shared/x.js";

// These mirrors serve RSS but ask for human verification on status pages.
export const RSS_ONLY = [
    "https://nitter.netbub.com",
    "https://shitter.privacy2026.st",
];

function instanceOrigin(value: string) {
    const url = URL.parse(value.trim());
    if (
        !url ||
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash
    ) {
        throw new Error(
            "NITTER_BASE_URLS must contain comma-separated HTTP(S) origins without paths or credentials.",
        );
    }
    return url.origin;
}

function readInstances(config: string | undefined) {
    const urls = config?.trim()
        ? [...new Set(config.split(",").map(instanceOrigin))]
        : [...RSS_ONLY, "https://xcopy.uk"];
    const hosts = new Set(NITTER_HOSTS);
    for (const url of urls) {
        hosts.add(new URL(url).host);
    }
    return { config, urls, hosts };
}

let instances: ReturnType<typeof readInstances> | undefined;

export function nitterConfig(): {
    urls: readonly string[];
    hosts: ReadonlySet<string>;
} {
    const config = process.env.NITTER_BASE_URLS;
    if (!instances || instances.config !== config) {
        instances = readInstances(config);
    }
    return instances;
}

export function xSubscription(value: string | URL) {
    return xTimeline(value, nitterConfig().hosts);
}

export function nitterTimelineUrl(
    feedUrl: string,
    baseUrl = nitterConfig().urls[0],
): string {
    const url = new URL(feedUrl);
    return new URL(`${url.pathname}${url.search}`, baseUrl).toString();
}
