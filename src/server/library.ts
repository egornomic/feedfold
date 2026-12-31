import { z } from "zod";
import { inputs, resourceId } from "../shared/api/inputs.js";
import type {
    ApiInput,
    ApiOperation,
    ApiOutput,
} from "../shared/api/operations.js";
import { ApplicationApiError, requireResource } from "./errors.js";
import { FeedSubscriptionService } from "./features/feeds/subscription-service.js";
import { QuotaExceededError } from "./quota.js";
import type { ApplicationServices } from "./runtime/application-runtime.js";

export interface Reader {
    userId: number;
    changed: () => void;
    // The local desktop has a single reader. Only the server relays article edits to other tabs.
    articleChanged?: (change?: ApiInput<"updateArticleState">) => void;
}

export type Operations = {
    [K in ApiOperation]: (
        reader: Reader,
        payload: unknown,
    ) => ApiOutput<K> | Promise<ApiOutput<K>>;
};

export const byId = z.strictObject({ id: resourceId });
const stateChange = byId.extend({ state: inputs.updateArticleState });

function edit<T extends z.ZodType>(input: T) {
    return byId.extend({ input });
}

// Both transports validate the same payload. Publish only after the write succeeds.
function change<I, O>(
    schema: z.ZodType<I>,
    apply: (userId: number, input: I) => O | Promise<O>,
) {
    return async (reader: Reader, payload: unknown) => {
        const result = await apply(reader.userId, schema.parse(payload));
        reader.changed();
        return result;
    };
}

function requireDeleted(deleted: boolean, resource: string): void {
    if (!deleted) {
        throw new ApplicationApiError(404, `${resource} was not found.`);
    }
}

export function bootstrap(
    services: ApplicationServices,
    userId: number,
    deviceId?: string,
) {
    return {
        ...services.database.bootstrap.getBootstrap(userId),
        aiSettings: services.aiService.getSettings(userId, deviceId),
    };
}

export function libraryOperations(services: ApplicationServices) {
    const { database, refreshService, extractionQueue } = services;
    const { articles, feeds, folders, rules, settings, opml } = database;
    const subscriptions = new FeedSubscriptionService(
        feeds,
        refreshService,
        database.quotas,
        services.webFeedService,
        services.feedDiscoveryTimeoutMs,
    );

    return {
        articles: ({ userId }, payload) =>
            articles.listArticlePage(userId, inputs.articles.parse(payload)),
        article: ({ userId }, payload) =>
            requireResource(
                articles.getArticle(userId, byId.parse(payload).id),
                "Article",
            ),
        loadFullContent: ({ userId }, payload) => {
            const { id } = byId.parse(payload);
            database.extractions.requestExtraction(userId, id);
            const article = requireResource(
                articles.getArticle(userId, id),
                "Article",
            );
            if (article.extractionStatus === "pending") {
                extractionQueue.prioritize(id);
            }
            return article;
        },
        updateArticleState: ({ userId, articleChanged }, payload) => {
            const change = stateChange.parse(payload);
            const article = requireResource(
                articles.updateArticleState(userId, change.id, change.state),
                "Article",
            );
            // A detached bookmark disappears altogether when it is unsaved.
            articleChanged?.(
                article.feedId === null && !article.isSaved
                    ? undefined
                    : change,
            );
            return article;
        },
        previewMarkRead: ({ userId }, payload) =>
            articles.previewMarkRead(
                userId,
                inputs.previewMarkRead.parse(payload),
            ),
        markRead: ({ userId, articleChanged }, payload) => {
            const body = inputs.markRead.parse(payload);
            const updated = articles.markArticlesRead(userId, body);
            const id =
                "articleIds" in body && body.articleIds.length === 1
                    ? body.articleIds[0]
                    : undefined;
            articleChanged?.(
                id && updated ? { id, state: { isRead: true } } : undefined,
            );
            return { updated };
        },

        refresh: ({ userId }, payload) =>
            subscriptions.refresh(
                userId,
                inputs.refresh.parse(payload ?? {}).feedIds,
            ),
        discoverFeed: ({ userId }, payload) =>
            subscriptions.discoverFeed(userId, inputs.url.parse(payload).url),
        analyzeWebPage: ({ userId }, payload) =>
            subscriptions.analyzeWebPage(userId, inputs.url.parse(payload).url),
        analyzeWebFeed: ({ userId }, payload) =>
            subscriptions.analyzeWebFeed(userId, byId.parse(payload).id),
        feed: ({ userId }, payload) =>
            requireResource(
                feeds.getFeed(userId, byId.parse(payload).id),
                "Feed",
            ),
        createFeed: change(inputs.createFeed, (userId, input) =>
            subscriptions.create(userId, input),
        ),
        updateFeed: change(edit(inputs.updateFeed), (userId, { id, input }) =>
            requireResource(feeds.updateFeed(userId, id, input), "Feed"),
        ),
        updateWebFeedSelection: change(
            edit(inputs.updateWebFeedSelection),
            (userId, { id, input }) =>
                subscriptions.updateWebFeedSelection(userId, id, input.config),
        ),
        deleteFeed: change(byId, (userId, { id }) =>
            requireDeleted(feeds.deleteFeed(userId, id), "Feed"),
        ),

        createFolder: change(inputs.createFolder, (userId, input) =>
            folders.createFolder(userId, input),
        ),
        updateFolder: change(
            edit(inputs.updateFolder),
            (userId, { id, input }) =>
                requireResource(
                    folders.updateFolder(userId, id, input),
                    "Folder",
                ),
        ),
        deleteFolder: change(byId, (userId, { id }) =>
            requireDeleted(folders.deleteFolder(userId, id), "Folder"),
        ),

        rules: ({ userId }) => ({ rules: rules.listRules(userId) }),
        previewRule: ({ userId }, payload) =>
            rules.previewRule(userId, inputs.previewRule.parse(payload)),
        createRule: change(inputs.createRule, (userId, input) =>
            rules.createRule(userId, input),
        ),
        updateRule: change(edit(inputs.updateRule), (userId, { id, input }) =>
            requireResource(rules.updateRule(userId, id, input), "Rule"),
        ),
        deleteRule: change(byId, (userId, { id }) =>
            requireDeleted(rules.deleteRule(userId, id), "Rule"),
        ),
        updateSettings: change(inputs.updateSettings, (userId, input) =>
            settings.updateSettings(userId, input),
        ),

        exportOpml: ({ userId }) => opml.export(userId),
        importOpml: change(inputs.importOpml, (userId, input) => {
            try {
                const { feedIds, ...result } = opml.import(userId, input.opml);
                refreshService.request(feedIds);
                return result;
            } catch (error) {
                if (error instanceof QuotaExceededError) {
                    throw error;
                }
                throw new ApplicationApiError(
                    400,
                    error instanceof Error ? error.message : String(error),
                );
            }
        }),
    } satisfies Partial<Operations>;
}
