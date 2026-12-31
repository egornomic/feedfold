import { JSDOM } from "jsdom";
import { xPostId } from "../shared/x.js";
import { readFeedResponse, USER_AGENT } from "./feed-http.js";
import { fetchPublic } from "./public-network.js";
import { QuotaExceededError, type QuotaService } from "./quota.js";
import { nitterConfig, xContentUrl } from "./x-links.js";

const CACHE_TTL_MS = 60_000;

export interface XPostMedia {
    url: string;
    posterUrl: string | null;
    aspectRatio: number | null;
}

interface CachedXMedia {
    expiresAt: number;
    media: XPostMedia;
}

type PublicFetcher = (
    value: string,
    options?: RequestInit,
) => Promise<Response>;

export interface XVideoResponse {
    response: Response;
    cancel: () => void;
}

function trustedCdnUrl(value: unknown, hostname: string): string | null {
    if (typeof value !== "string") {
        return null;
    }
    try {
        const url = new URL(value);
        return url.protocol === "https:" &&
            url.hostname.toLowerCase() === hostname
            ? url.href
            : null;
    } catch {
        return null;
    }
}

export function xSyndicationToken(postId: string): string {
    if (!/^\d{1,30}$/.test(postId)) {
        throw new Error("Invalid X post ID");
    }
    return ((Number(postId) / 1e15) * Math.PI)
        .toString(36)
        .replace(/(0+|\.)/g, "");
}

export function parseXPostMedia(payload: unknown): XPostMedia {
    const root = payload as {
        mediaDetails?: unknown;
        video?: unknown;
    };
    const details = Array.isArray(root?.mediaDetails) ? root.mediaDetails : [];
    const detail = details.find(
        (item) =>
            (item as { type?: unknown })?.type === "video" ||
            (item as { type?: unknown })?.type === "animated_gif",
    ) as
        | {
              media_url_https?: unknown;
              video_info?: { aspect_ratio?: unknown; variants?: unknown };
          }
        | undefined;
    const legacyVideo = root?.video as
        | { poster?: unknown; aspectRatio?: unknown; variants?: unknown }
        | undefined;
    const variants = Array.isArray(detail?.video_info?.variants)
        ? detail.video_info.variants
        : Array.isArray(legacyVideo?.variants)
          ? legacyVideo.variants
          : [];
    const playable = variants
        .map(
            (variant) =>
                variant as {
                    content_type?: unknown;
                    type?: unknown;
                    bitrate?: unknown;
                    url?: unknown;
                    src?: unknown;
                },
        )
        .filter(
            (variant) => (variant.content_type ?? variant.type) === "video/mp4",
        )
        .map((variant) => ({
            bitrate: typeof variant.bitrate === "number" ? variant.bitrate : 0,
            url: trustedCdnUrl(variant.url ?? variant.src, "video.twimg.com"),
        }))
        .filter((variant): variant is { bitrate: number; url: string } =>
            Boolean(variant.url),
        )
        .sort((left, right) => right.bitrate - left.bitrate)[0];
    if (!playable) {
        throw new Error("X post did not expose a playable MP4");
    }

    return postMedia(
        playable.url,
        detail?.media_url_https ?? legacyVideo?.poster,
        detail?.video_info?.aspect_ratio ?? legacyVideo?.aspectRatio,
    );
}

function postMedia(url: string, poster: unknown, ratio: unknown): XPostMedia {
    const aspectRatio =
        Array.isArray(ratio) &&
        typeof ratio[0] === "number" &&
        typeof ratio[1] === "number" &&
        ratio[0] > 0 &&
        ratio[1] > 0
            ? ratio[0] / ratio[1]
            : null;
    return {
        url,
        posterUrl: trustedCdnUrl(poster, "pbs.twimg.com"),
        aspectRatio,
    };
}

function nitterPostMedia(
    html: string,
    instanceUrl: string,
    postId: string,
): XPostMedia | null {
    const post = JSDOM.fragment(html).getElementById("m");
    const link = post
        ?.querySelector(".tweet-date a[href]")
        ?.getAttribute("href");
    if (!post || xPostId(xContentUrl(link ?? null, instanceUrl)) !== postId) {
        return null;
    }

    // Only the post's own attachments belong to this ID. Quotes and replies
    // can contain videos from other posts on the same page.
    const video = post.querySelector(".tweet-body > .attachments video");
    if (!video) {
        return null;
    }
    const src =
        video.getAttribute("data-url") ??
        video.getAttribute("src") ??
        video.querySelector('source[type="video/mp4"]')?.getAttribute("src");
    const url = trustedCdnUrl(
        xContentUrl(src ?? null, instanceUrl),
        "video.twimg.com",
    );
    if (!url) {
        return null;
    }
    const { pathname } = new URL(url);
    if (!pathname.endsWith(".mp4")) {
        return null;
    }
    return postMedia(
        url,
        xContentUrl(video.getAttribute("poster"), instanceUrl),
        pathname
            .match(/\/(\d+)x(\d+)\//)
            ?.slice(1)
            .map(Number),
    );
}

export class XMediaService {
    private readonly cache = new Map<string, CachedXMedia>();

    constructor(
        private readonly timeoutMs = 15_000,
        private readonly fetcher: PublicFetcher = fetchPublic,
        private readonly quotas?: QuotaService,
    ) {}

    async mediaForPost(postId: string): Promise<XPostMedia> {
        const cached = this.cache.get(postId);
        if (cached && cached.expiresAt > Date.now()) {
            return cached.media;
        }
        const token = xSyndicationToken(postId);
        const apiUrl =
            `https://cdn.syndication.twimg.com/tweet-result?id=${postId}` +
            `&lang=en&token=${token}`;
        for (const instance of [null, ...nitterConfig().urls]) {
            const url = instance ? `${instance}/i/status/${postId}` : apiUrl;
            const fetchMedia = async () => {
                const response = await this.fetcher(url, {
                    headers: {
                        Accept: instance ? "text/html" : "application/json",
                        "User-Agent": USER_AGENT,
                    },
                    redirect: "follow",
                    signal: AbortSignal.timeout(this.timeoutMs),
                });
                if (!response.ok) {
                    await response.body?.cancel();
                    return null;
                }
                const source = await readFeedResponse(response);
                return instance
                    ? nitterPostMedia(source, response.url || instance, postId)
                    : parseXPostMedia(JSON.parse(source));
            };
            try {
                const media = this.quotas
                    ? await this.quotas.runOutbound(fetchMedia)
                    : await fetchMedia();
                if (media) {
                    this.cache.set(postId, {
                        expiresAt: Date.now() + CACHE_TTL_MS,
                        media,
                    });
                    return media;
                }
            } catch (error) {
                if (error instanceof QuotaExceededError) {
                    throw error;
                }
            }
        }
        throw new Error("X post did not expose a playable MP4");
    }

    async videoResponse(
        media: XPostMedia,
        range?: string,
    ): Promise<XVideoResponse> {
        const controller = new AbortController();
        let timeout: ReturnType<typeof setTimeout>;
        const armTimeout = () => {
            clearTimeout(timeout);
            timeout = setTimeout(() => controller.abort(), this.timeoutMs);
        };
        const cancel = () => {
            clearTimeout(timeout);
            controller.abort();
        };
        armTimeout();
        try {
            const fetchMedia = () =>
                this.fetcher(media.url, {
                    headers: {
                        Accept: "video/mp4",
                        "User-Agent": USER_AGENT,
                        ...(range ? { Range: range } : {}),
                    },
                    redirect: "follow",
                    signal: controller.signal,
                });
            const response = this.quotas
                ? await this.quotas.runOutbound(fetchMedia)
                : await fetchMedia();
            if (!response.ok && response.status !== 416) {
                throw new Error(`X video returned HTTP ${response.status}`);
            }
            const body = response.body?.pipeThrough(
                new TransformStream<Uint8Array, Uint8Array>({
                    transform(chunk, stream) {
                        armTimeout();
                        stream.enqueue(chunk);
                    },
                    flush() {
                        clearTimeout(timeout);
                    },
                }),
            );
            return {
                response: body
                    ? new Response(body, {
                          status: response.status,
                          statusText: response.statusText,
                          headers: response.headers,
                      })
                    : response,
                cancel,
            };
        } catch (error) {
            cancel();
            throw error;
        }
    }
}
