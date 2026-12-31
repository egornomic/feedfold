import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { inputs } from "../../../shared/api/inputs.js";
import {
    browserDeviceId,
    idParams,
    missing,
    recentAuthRoute,
    type UserId,
} from "../../http/routes.js";
import type { AiService } from "./service.js";

const aiFeatureParams = z.object({ feature: inputs.aiFeature });
const aiProviderParams = z.object({ provider: inputs.aiProvider });

export async function aiRoutes(
    app: FastifyInstance,
    {
        ai,
        userId,
        notifyReaders,
    }: {
        ai: AiService;
        userId: UserId;
        notifyReaders: (request: FastifyRequest) => void;
    },
): Promise<void> {
    app.patch("/api/ai/features/:feature", async (request) => {
        const { feature } = aiFeatureParams.parse(request.params);
        const body = inputs.updateAiFeature.parse(request.body);
        const settings = ai.setFeatureSetting(
            userId(request),
            feature,
            body.provider,
            body.model,
            browserDeviceId(request),
        );
        notifyReaders(request);
        return settings;
    });

    app.get("/api/ai/providers/:provider/key", async (request) => {
        const { provider } = aiProviderParams.parse(request.params);
        return {
            encryptedApiKey: ai.browserKey(
                userId(request),
                browserDeviceId(request, true),
                provider,
            ),
        };
    });

    app.put(
        "/api/ai/providers/:provider/key",
        recentAuthRoute,
        async (request) => {
            const { provider } = aiProviderParams.parse(request.params);
            const { encryptedApiKey } = inputs.saveBrowserAiKey.parse(
                request.body,
            );
            const settings = ai.setBrowserKey(
                userId(request),
                browserDeviceId(request, true),
                provider,
                encryptedApiKey,
            );
            notifyReaders(request);
            return settings;
        },
    );

    app.delete(
        "/api/ai/providers/:provider/key",
        recentAuthRoute,
        async (request) => {
            const { provider } = aiProviderParams.parse(request.params);
            const settings = ai.deleteApiKey(
                userId(request),
                provider,
                browserDeviceId(request, true),
            );
            notifyReaders(request);
            return settings;
        },
    );

    app.post("/api/articles/:id/summary", async (request, reply) => {
        const { id } = idParams.parse(request.params);
        const { promptId, regenerate, credential } =
            inputs.summarizeArticle.parse(request.body ?? {});
        const summary = await ai.summarizeArticle(
            userId(request),
            id,
            promptId,
            regenerate,
            credential,
        );
        return summary ?? missing(reply, "Article");
    });

    app.post("/api/articles/:id/translation", async (request, reply) => {
        const { id } = idParams.parse(request.params);
        const { sourceKind, credential } = inputs.translateArticle.parse(
            request.body,
        );
        const translation = await ai.translateArticle(
            userId(request),
            id,
            sourceKind,
            credential,
        );
        return translation ?? missing(reply, "Article");
    });
}
