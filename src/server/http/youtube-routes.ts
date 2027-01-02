import type { FastifyInstance } from "fastify";
import { inputs } from "../../shared/api/inputs.js";
import {
    YOUTUBE_SYNC_UNAVAILABLE,
    type YouTubeConnectionResult,
} from "../../shared/youtube-sync.js";
import { ApplicationApiError } from "../errors.js";
import type { YouTubeService } from "../features/youtube/service.js";
import type { RequestSession } from "./access.js";
import { secureRequest, sessionCookie } from "./session.js";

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
            YOUTUBE_SYNC_UNAVAILABLE,
    );
    app.post("/api/youtube/connect", async (request, reply) => {
        const youtube = service();
        const {
            user: { id: userId },
            token,
        } = options.session(request);
        const { filterShorts } = inputs.connectYouTube.parse(
            request.body ?? {},
        );
        const result = youtube.beginAuthorization(userId, token, filterShorts);
        if ("retryAfter" in result) {
            return reply
                .header("Retry-After", result.retryAfter)
                .code(429)
                .send({
                    error: "Too many YouTube connection attempts. Try again in a few minutes.",
                });
        }
        reply.header(
            "Set-Cookie",
            sessionCookie(token, secureRequest(request, options.publicOrigin)),
        );
        return result;
    });
    app.get("/api/youtube/callback", async (request, reply) => {
        const { user, token } = options.session(request);
        let result: YouTubeConnectionResult = "failed";
        try {
            result = await service().completeAuthorization(
                user.id,
                token,
                request.query,
            );
        } catch {
            // Never include Google's response or credentials in the redirect.
        }
        return reply.redirect(`/settings/feeds?youtube=${result}`, 303);
    });
    app.delete("/api/youtube", async (request, reply) => {
        const { removeFeeds } = inputs.disconnectYouTube.parse(request.body);
        await service().disconnect(
            options.session(request).user.id,
            removeFeeds,
        );
        return reply.code(204).send();
    });
}
