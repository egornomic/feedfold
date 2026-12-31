import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { YouTubeStatus } from "../../../shared/youtube.js";
import { ApplicationApiError } from "../../errors.js";
import type { RequestSession } from "../../http/access.js";
import { secureRequest, sessionCookie } from "../../http/session.js";
import type { YouTubeService } from "./service.js";

const callback = z.object({
    state: z.string().min(1).max(200),
    code: z.string().max(4096).optional(),
    error: z.string().max(200).optional(),
});
export const unavailableYouTube: YouTubeStatus = {
    available: false,
    connected: false,
    channelTitle: null,
    lastSyncAt: null,
    nextSyncAt: null,
    feedCount: 0,
    error: null,
};

export async function youtubeRoutes(
    app: FastifyInstance,
    options: {
        youtube: YouTubeService | undefined;
        session: RequestSession;
        publicOrigin: string | undefined;
    },
): Promise<void> {
    const service = () => {
        if (!options.youtube) {
            throw new ApplicationApiError(
                503,
                "YouTube connections are unavailable.",
            );
        }
        return options.youtube;
    };
    app.get(
        "/api/youtube",
        async (request) =>
            options.youtube?.status(options.session(request).user.id) ??
            unavailableYouTube,
    );
    app.post("/api/youtube/connect", async (request, reply) => {
        const youtube = service();
        const {
            user: { id: userId },
            token,
        } = options.session(request);
        const { filterShorts } = z
            .object({ filterShorts: z.boolean().default(false) })
            .parse(request.body ?? {});
        const retryAfter = youtube.consumeConnectionAttempt(userId);
        if (retryAfter !== null) {
            return reply.header("Retry-After", retryAfter).code(429).send({
                error: "Too many YouTube connection attempts. Try again in a few minutes.",
            });
        }
        const url = youtube.authorize(userId, token, filterShorts);
        reply.header(
            "Set-Cookie",
            sessionCookie(token, secureRequest(request, options.publicOrigin)),
        );
        return { url };
    });
    app.get("/api/youtube/callback", async (request, reply) => {
        const input = callback.safeParse(request.query);
        let result = "failed";
        if (input.success) {
            const { user, token } = options.session(request);
            try {
                const { verifier, filterShorts } = service().consumeState(
                    user.id,
                    token,
                    input.data.state,
                );
                if (input.data.error) {
                    result = "cancelled";
                } else if (input.data.code) {
                    await service().connect(
                        user.id,
                        input.data.code,
                        verifier,
                        filterShorts,
                    );
                    result = "connected";
                }
            } catch {
                /* Do not expose Google's callback or tokens in error output. */
            }
        }
        return reply.redirect(`/settings/feeds?youtube=${result}`, 303);
    });
    app.delete("/api/youtube", async (request, reply) => {
        const { removeFeeds } = z
            .object({ removeFeeds: z.boolean() })
            .parse(request.body);
        await service().disconnect(
            options.session(request).user.id,
            removeFeeds,
        );
        return reply.code(204).send();
    });
}
