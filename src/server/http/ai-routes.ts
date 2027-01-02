import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { inputs } from "../../shared/api/inputs.js";
import { requireResource } from "../errors.js";
import type { AiService } from "../features/ai/service.js";
import {
    browserDeviceId,
    idParams,
    recentAuthRoute,
    requireBrowserDevice,
    type UserId,
} from "./routes.js";

// Only a web browser supplies its device credential for a single generation.
const credential = inputs.saveAiProviderKey.exactOptional();
const summaryRequest = inputs.summarizeArticle.extend({ credential });
const translationRequest = inputs.translateArticle.extend({ credential });
const saveBrowserAiKey = z
    .object({
        encryptedApiKey: z
            .string()
            .max(20_000)
            .regex(/^browser-v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{23,}$/),
    })
    .strict();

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
    app.patch("/api/ai/features/article_summary", async (request) => {
        const body = inputs.updateAiModel.parse(request.body);
        const settings = ai.models.setModel(
            userId(request),
            body.provider,
            body.model,
            browserDeviceId(request),
        );
        notifyReaders(request);
        return settings;
    });

    app.get("/api/ai/providers/:provider/key", async (request) => {
        const { provider } = inputs.aiProvider.parse(request.params);
        return {
            encryptedApiKey: ai.models.browserKey(
                userId(request),
                requireBrowserDevice(request),
                provider,
            ),
        };
    });

    app.put(
        "/api/ai/providers/:provider/key",
        recentAuthRoute,
        async (request) => {
            const { provider } = inputs.aiProvider.parse(request.params);
            const { encryptedApiKey } = saveBrowserAiKey.parse(request.body);
            const settings = ai.models.setBrowserKey(
                userId(request),
                requireBrowserDevice(request),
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
            const { provider } = inputs.aiProvider.parse(request.params);
            const settings = ai.models.deleteApiKey(
                userId(request),
                provider,
                requireBrowserDevice(request),
            );
            notifyReaders(request);
            return settings;
        },
    );

    app.post("/api/articles/:id/summary", async (request) => {
        const { id } = idParams.parse(request.params);
        const { promptId, regenerate, credential } = summaryRequest.parse(
            request.body ?? {},
        );
        const summary = await ai.summarizeArticle(
            userId(request),
            id,
            promptId,
            regenerate,
            credential,
        );
        return requireResource(summary, "Article");
    });

    app.post("/api/articles/:id/translation", async (request) => {
        const { id } = idParams.parse(request.params);
        const { sourceKind, credential } = translationRequest.parse(
            request.body,
        );
        const translation = await ai.translateArticle(
            userId(request),
            id,
            sourceKind,
            credential,
        );
        return requireResource(translation, "Article");
    });
}
