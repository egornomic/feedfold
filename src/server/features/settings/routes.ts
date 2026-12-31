import type { FastifyInstance } from "fastify";
import { inputs } from "../../../shared/api/inputs.js";
import type { UserId } from "../../http/routes.js";
import type { SettingsRepository } from "./repository.js";

export async function settingsRoutes(
    app: FastifyInstance,
    { settings, userId }: { settings: SettingsRepository; userId: UserId },
): Promise<void> {
    app.patch("/api/settings", async (request) =>
        settings.updateSettings(
            userId(request),
            inputs.updateSettings.parse(request.body),
        ),
    );
}
