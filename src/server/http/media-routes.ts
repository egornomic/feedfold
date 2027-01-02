import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { inputs } from "../../shared/api/inputs.js";
import { requireResource } from "../errors.js";
import type { ArticleMediaService } from "../features/articles/media.js";
import { idParams, type UserId } from "./routes.js";

export async function mediaRoutes(
    app: FastifyInstance,
    {
        mediaService,
        userId,
    }: {
        mediaService: ArticleMediaService;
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

    const mediaItemParams = idParams.extend({
        index: z.coerce.number().int().min(0).max(99),
    });

    app.get(
        "/api/articles/:id/telegram-media/:index/source",
        async (request, reply) => {
            const { id, index } = mediaItemParams.parse(request.params);
            const items = await mediaService.telegramItems(userId(request), id);
            return reply.redirect(
                requireResource(items[index], "Telegram media").sourceUrl,
            );
        },
    );

    app.get(
        "/api/articles/:id/telegram-media/:index/poster",
        async (request, reply) => {
            const { id, index } = mediaItemParams.parse(request.params);
            const items = await mediaService.telegramItems(userId(request), id);
            return reply.redirect(
                requireResource(
                    items[index]?.posterUrl,
                    "Telegram media poster",
                ),
            );
        },
    );

    const xMediaParams = idParams.extend({
        postId: inputs.xPostId,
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
            const { response, cancel } = await mediaService.xVideo(
                userId(request),
                id,
                postId,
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
            return reply.redirect(
                requireResource(media.posterUrl, "X video poster"),
            );
        },
    );
}
