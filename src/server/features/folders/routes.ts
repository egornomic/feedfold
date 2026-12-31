import type { FastifyInstance } from "fastify";
import { inputs } from "../../../shared/api/inputs.js";
import { idParams, missing, type UserId } from "../../http/routes.js";
import type { FolderRepository } from "./repository.js";

export async function folderRoutes(
    app: FastifyInstance,
    { folders, userId }: { folders: FolderRepository; userId: UserId },
): Promise<void> {
    app.post("/api/folders", async (request) => {
        const body = inputs.createFolder.parse(request.body);
        return folders.createFolder(userId(request), body);
    });

    app.patch("/api/folders/:id", async (request, reply) => {
        const { id } = idParams.parse(request.params);
        const body = inputs.updateFolder.parse(request.body);
        const folder = folders.updateFolder(userId(request), id, body);
        return folder ?? missing(reply, "Folder");
    });

    app.delete("/api/folders/:id", async (request, reply) => {
        const { id } = idParams.parse(request.params);
        if (!folders.deleteFolder(userId(request), id)) {
            return missing(reply, "Folder");
        }
        return reply.code(204).send();
    });
}
