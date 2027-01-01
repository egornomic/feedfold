import { JSDOM } from "jsdom";
import type { PostMedia } from "../../../../shared/types.js";
import { xPostId } from "../../../../shared/x.js";
import { XMirrors } from "../../../content/x-mirrors.js";
import type { PublisherClient } from "../../../network/publisher.js";
import { QuotaExceededError } from "../../../quota.js";

import { cachedPostMedia } from "../post-media.js";

interface XVideoResponse {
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

export function parseXPostMedia(payload: unknown): PostMedia {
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

function postMedia(url: string, poster: unknown, ratio: unknown): PostMedia {
    const aspectRatio =
        Array.isArray(ratio) &&
        typeof ratio[0] === "number" &&
        typeof ratio[1] === "number" &&
        ratio[0] > 0 &&
        ratio[1] > 0
            ? ratio[0] / ratio[1]
            : null;
    return {
        sourceUrl: url,
        posterUrl: trustedCdnUrl(poster, "pbs.twimg.com"),
        aspectRatio,
    };
}

function nitterPostMedia(
    html: string,
    instanceUrl: string,
    postId: string,
    xMirrors: XMirrors,
): PostMedia | null {
    const post = JSDOM.fragment(html).getElementById("m");
    const link = post
        ?.querySelector(".tweet-date a[href]")
        ?.getAttribute("href");
    if (
        !post ||
        xPostId(xMirrors.resolve(link ?? null, instanceUrl)) !== postId
    ) {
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
        xMirrors.resolve(src ?? null, instanceUrl),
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
        xMirrors.resolve(video.getAttribute("poster"), instanceUrl),
        pathname
            .match(/\/(\d+)x(\d+)\//)
            ?.slice(1)
            .map(Number),
    );
}

export class XMediaService {
    constructor(
        private readonly publisher: PublisherClient,
        private readonly timeoutMs: number,
        private readonly xMirrors = new XMirrors(),
    ) {}

    readonly mediaForPost = cachedPostMedia(
        async (postId): Promise<PostMedia> => {
            const token = xSyndicationToken(postId);
            const apiUrl =
                `https://cdn.syndication.twimg.com/tweet-result?id=${postId}` +
                `&lang=en&token=${token}`;
            for (const instance of [null, ...this.xMirrors.urls]) {
                const url = instance
                    ? `${instance}/i/status/${postId}`
                    : apiUrl;
                try {
                    const response = await this.publisher.read(url, {
                        accept: instance ? "text/html" : "application/json",
                        signal: AbortSignal.timeout(this.timeoutMs),
                    });
                    if (!response.ok) {
                        continue;
                    }
                    const media = instance
                        ? nitterPostMedia(
                              response.source,
                              response.url,
                              postId,
                              this.xMirrors,
                          )
                        : parseXPostMedia(JSON.parse(response.source));
                    if (media) {
                        return media;
                    }
                } catch (error) {
                    if (error instanceof QuotaExceededError) {
                        throw error;
                    }
                }
            }
            throw new Error("X post did not expose a playable MP4");
        },
    );

    async videoResponse(
        sourceUrl: string,
        range?: string,
    ): Promise<XVideoResponse> {
        const controller = new AbortController();
        let timeout: ReturnType<typeof setTimeout>;
        let release: (() => void) | undefined;
        const finish = () => {
            clearTimeout(timeout);
            release?.();
            release = undefined;
        };
        const cancel = () => {
            finish();
            controller.abort();
        };
        const armTimeout = () => {
            clearTimeout(timeout);
            timeout = setTimeout(cancel, this.timeoutMs);
        };
        armTimeout();
        try {
            const download = await this.publisher.open(sourceUrl, {
                accept: "video/mp4",
                ...(range && { headers: { Range: range } }),
                signal: controller.signal,
            });
            release = download.release;
            const { response } = download;
            if (!response.ok && response.status !== 416) {
                throw new Error(`X video returned HTTP ${response.status}`);
            }
            const body = response.body?.pipeThrough(
                new TransformStream<Uint8Array, Uint8Array>({
                    transform(chunk, stream) {
                        armTimeout();
                        stream.enqueue(chunk);
                    },
                    flush: finish,
                }),
            );
            if (!body) {
                finish();
            }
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
