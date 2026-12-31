import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { idParams, missing, type UserId } from "../../http/routes.js";
import { QuotaExceededError } from "../../quota.js";
import type { XMediaService } from "../feeds/x/media.js";
import type { ArticleMediaService } from "./media.js";

export async function mediaRoutes(
    app: FastifyInstance,
    {
        mediaService,
        xMedia,
        userId,
    }: {
        mediaService: ArticleMediaService;
        xMedia: XMediaService;
        userId: UserId;
    },
): Promise<void> {
    app.get("/api/articles/:id/telegram-media", async (request) => {
        const { id } = idParams.parse(request.params);
        const items = await mediaService.telegramItems(userId(request), id);
        return {
            items: items.map((item, index) => ({
                kind: item.kind,
                sourceUrl: `/api/articles/${id}/telegram-media/${index}/source`,
                posterUrl:
                    item.kind === "video" && item.posterUrl
                        ? `/api/articles/${id}/telegram-media/${index}/poster`
                        : null,
                aspectRatio: item.aspectRatio,
            })),
        };
    });

    app.get(
        "/api/articles/:id/telegram-media-preview",
        async (request, reply) => {
            const { id } = idParams.parse(request.params);
            return reply.redirect(
                await mediaService.telegramPreviewUrl(userId(request), id),
            );
        },
    );

    const mediaItemParams = z.object({
        id: z.coerce.number().int().positive(),
        index: z.coerce.number().int().min(0).max(99),
    });

    app.get(
        "/api/articles/:id/telegram-media/:index/source",
        async (request, reply) => {
            const { id, index } = mediaItemParams.parse(request.params);
            const items = await mediaService.telegramItems(userId(request), id);
            const item = items[index];
            return item
                ? reply.redirect(item.url)
                : missing(reply, "Telegram media");
        },
    );

    app.get(
        "/api/articles/:id/telegram-media/:index/poster",
        async (request, reply) => {
            const { id, index } = mediaItemParams.parse(request.params);
            const items = await mediaService.telegramItems(userId(request), id);
            const posterUrl = items[index]?.posterUrl;
            return posterUrl
                ? reply.redirect(posterUrl)
                : missing(reply, "Telegram media poster");
        },
    );

    const xMediaParams = idParams.extend({
        postId: z.string().regex(/^\d{1,30}$/),
    });

    app.get("/api/articles/:id/x-media/:postId", async (request) => {
        const { id, postId } = xMediaParams.parse(request.params);
        const media = await mediaService.xMedia(userId(request), id, postId);
        return {
            sourceUrl: `/api/articles/${id}/x-media/${postId}/source`,
            posterUrl: media.posterUrl
                ? `/api/articles/${id}/x-media/${postId}/poster`
                : null,
            aspectRatio: media.aspectRatio,
        };
    });

    app.get(
        "/api/articles/:id/x-media/:postId/source",
        async (request, reply) => {
            const { id, postId } = xMediaParams.parse(request.params);
            const media = await mediaService.xMedia(
                userId(request),
                id,
                postId,
            );
            try {
                const { response, cancel } = await xMedia.videoResponse(
                    media,
                    request.headers.range,
                );
                for (const name of [
                    "content-type",
                    "content-length",
                    "content-range",
                    "accept-ranges",
                ]) {
                    const value = response.headers.get(name);
                    if (value) {
                        reply.header(name, value);
                    }
                }
                reply.code(response.status);
                if (!response.body) {
                    cancel();
                    return reply.send();
                }
                const stream = Readable.fromWeb(
                    response.body as unknown as NodeReadableStream<Uint8Array>,
                );
                stream.once("close", cancel);
                return reply.send(stream);
            } catch (error) {
                if (error instanceof QuotaExceededError) {
                    throw error;
                }
                return reply.code(502).send({
                    error: "X video is temporarily unavailable. Try again.",
                });
            }
        },
    );

    app.get(
        "/api/articles/:id/x-media/:postId/poster",
        async (request, reply) => {
            const { id, postId } = xMediaParams.parse(request.params);
            const media = await mediaService.xMedia(
                userId(request),
                id,
                postId,
            );
            return media?.posterUrl
                ? reply.redirect(media.posterUrl)
                : missing(reply, "X video poster");
        },
    );
}
