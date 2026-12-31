import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ApiInput } from "../../shared/api/operations.js";
import { WebFeedError } from "../features/feeds/web/error.js";
import { bootstrap, libraryOperations, type Reader } from "../library.js";
import type { ApplicationServices } from "../runtime/application-runtime.js";
import { browserDeviceId, idParams, missing, type UserId } from "./routes.js";

const articleQuery = z.looseObject({
    feedId: z.coerce.number().optional(),
    folderId: z.coerce.number().optional(),
    limit: z.coerce.number().optional(),
    anchorId: z.coerce.number().optional(),
});

type Action = (reader: Reader, payload: unknown) => unknown;

export async function libraryRoutes(
    app: FastifyInstance,
    {
        services,
        userId,
        notifyReaders,
    }: {
        services: ApplicationServices;
        userId: UserId;
        notifyReaders: (
            request: FastifyRequest,
            change?: ApiInput<"updateArticleState">,
        ) => void;
    },
): Promise<void> {
    const ops = libraryOperations(services);
    const { webFeedService } = services;
    function reader(request: FastifyRequest): Reader {
        const notify = (change?: ApiInput<"updateArticleState">) =>
            notifyReaders(request, change);
        return {
            userId: userId(request),
            changed: notify,
            articleChanged: notify,
        };
    }

    const body = (action: Action) => async (request: FastifyRequest) =>
        action(reader(request), request.body);
    const byId = (action: Action) => async (request: FastifyRequest) =>
        action(reader(request), idParams.parse(request.params));
    const edit = (action: Action) => async (request: FastifyRequest) =>
        action(reader(request), {
            ...idParams.parse(request.params),
            input: request.body,
        });
    const remove =
        (action: Action) =>
        async (request: FastifyRequest, reply: FastifyReply) => {
            await action(reader(request), idParams.parse(request.params));
            return reply.code(204).send();
        };

    app.get("/api/bootstrap", async (request) =>
        bootstrap(services, userId(request), browserDeviceId(request)),
    );
    app.get("/api/articles", async (request) =>
        ops.articles(reader(request), articleQuery.parse(request.query)),
    );
    app.get("/api/articles/:id", byId(ops.article));
    app.patch("/api/articles/:id/state", async (request) =>
        ops.updateArticleState(reader(request), {
            ...idParams.parse(request.params),
            state: request.body,
        }),
    );
    app.post("/api/articles/mark-read/preview", body(ops.previewMarkRead));
    app.post("/api/articles/mark-read", body(ops.markRead));
    app.post("/api/articles/:id/extract", byId(ops.loadFullContent));

    app.get("/api/feeds/:id", byId(ops.feed));
    app.post("/api/feeds/discover", body(ops.discoverFeed));
    app.post("/api/web-feeds/analyze", body(ops.analyzeWebPage));
    app.post("/api/feeds/:id/web-feed/analyze", byId(ops.analyzeWebFeed));
    app.patch("/api/feeds/:id/web-feed", edit(ops.updateWebFeedSelection));
    app.post("/api/feeds", body(ops.createFeed));
    app.patch("/api/feeds/:id", edit(ops.updateFeed));
    app.delete("/api/feeds/:id", remove(ops.deleteFeed));
    app.post("/api/refresh", body(ops.refresh));
    app.post("/api/feeds/:id/refresh", async (request) => {
        const account = reader(request);
        const { id } = ops.feed(account, idParams.parse(request.params));
        return ops.refresh(account, { feedIds: [id] });
    });

    app.post("/api/folders", body(ops.createFolder));
    app.patch("/api/folders/:id", edit(ops.updateFolder));
    app.delete("/api/folders/:id", remove(ops.deleteFolder));
    app.get("/api/rules", async (request) => ops.rules(reader(request)));
    app.post("/api/rules/preview", body(ops.previewRule));
    app.post("/api/rules", body(ops.createRule));
    app.patch("/api/rules/:id", edit(ops.updateRule));
    app.delete("/api/rules/:id", remove(ops.deleteRule));
    app.patch("/api/settings", body(ops.updateSettings));

    app.get(
        "/api/web-feed-snapshots/:id",
        {
            config: { responsePolicy: "webFeedSnapshot" },
        },
        async (request, reply) => {
            if (!webFeedService) {
                return missing(reply, "Page preview");
            }
            const { id } = z
                .object({ id: z.string().min(1).max(200) })
                .parse(request.params);
            try {
                const snapshot = webFeedService.snapshot(
                    String(userId(request)),
                    id,
                );
                return reply.type("text/html; charset=utf-8").send(snapshot);
            } catch (error) {
                if (error instanceof WebFeedError) {
                    return reply.code(404).send({
                        error:
                            "This page preview has expired. Reload the page, " +
                            "then choose the entries again.",
                        code: error.kind,
                    });
                }
                throw error;
            }
        },
    );

    app.post("/api/opml/import", body(ops.importOpml));
    app.get("/api/opml/export", async (request, reply) => {
        return reply
            .header("Content-Type", "text/x-opml; charset=utf-8")
            .header(
                "Content-Disposition",
                'attachment; filename="feedfold-subscriptions.opml"',
            )
            .send(ops.exportOpml(reader(request)));
    });
}
