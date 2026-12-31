import { z } from "zod";
import { resourceId as id, inputs } from "../shared/api/inputs.js";
import type { ApiOperation, ApiOutput } from "../shared/api/operations.js";
import { accountActivityTouchBefore } from "./account-activity.js";
import { ApplicationApiError, requireResource } from "./errors.js";
import { ArticleMediaService } from "./features/articles/media.js";
import type { WebFeedService } from "./features/feeds/web/service.js";
import {
    bootstrap,
    byId,
    libraryOperations,
    type Operations,
} from "./library.js";
import type { ApplicationServices } from "./runtime/application-runtime.js";

function macOsAuthentication(): never {
    throw new ApplicationApiError(
        400,
        "Account authentication is managed by macOS.",
    );
}

export const LOCAL_USER_ID = 1;
const LOCAL_USER = {
    id: "local",
    username: "On this Mac",
    hasPassword: false,
} as const;

/** Only the operation is known until a transport's payload has been validated. */
interface UntrustedApiRequest {
    operation: ApiOperation;
    payload?: unknown;
}

const xMediaId = byId.extend({ postId: z.string().regex(/^\d{1,30}$/) });
const summary = inputs.summarizeArticle.extend({ id });
const translation = inputs.translateArticle.extend({ id });
const aiFeature = z.strictObject({
    feature: inputs.aiFeature,
    input: inputs.updateAiFeature,
});
const providerKey = inputs.saveAiProviderKey.extend({
    provider: inputs.aiProvider,
});
const aiProvider = z.strictObject({ provider: inputs.aiProvider });

export interface ApplicationApiServices extends ApplicationServices {
    webFeedService: WebFeedService;
}

/**
 * The single-user application boundary used by local desktop transports.
 * It intentionally has no HTTP, cookies, or account lifecycle.
 */
export class ApplicationApi {
    readonly #media: ArticleMediaService;
    readonly #handlers: Operations;

    constructor(private readonly services: ApplicationApiServices) {
        this.#media = new ArticleMediaService(services);
        const ai = services.aiService;
        this.#handlers = {
            ...libraryOperations(services),
            session: () => ({ user: LOCAL_USER }),
            login: () => ({ user: LOCAL_USER }),
            register: () => ({ user: LOCAL_USER }),
            logout: () => undefined,
            authConfig: () => ({
                registrationAvailable: false,
                registrationMode: "closed",
                passkeysAvailable: false,
            }),
            invitations: () => ({
                enabled: false,
                allowance: { kind: "limited", remaining: 0 },
                invitations: [],
            }),
            passkeys: () => ({ passkeys: [], hasPassword: false }),
            createInvitation: macOsAuthentication,
            revokeInvitation: macOsAuthentication,
            changePassword: macOsAuthentication,
            removePassword: macOsAuthentication,
            deleteAccount: macOsAuthentication,
            passkeySignupOptions: macOsAuthentication,
            completePasskeySignup: macOsAuthentication,
            stepUpPassword: macOsAuthentication,
            stepUpPasskeyOptions: macOsAuthentication,
            stepUpPasskey: macOsAuthentication,
            passkeyRegistrationOptions: macOsAuthentication,
            registerPasskey: macOsAuthentication,
            renamePasskey: macOsAuthentication,
            deletePasskey: macOsAuthentication,
            passkeyAuthenticationOptions: macOsAuthentication,
            passkeyLogin: macOsAuthentication,

            bootstrap: ({ userId }) => bootstrap(services, userId),
            telegramArticleMedia: async ({ userId }, payload) => {
                const body = byId.parse(payload);
                const items = await this.#media.telegramItems(userId, body.id);
                return {
                    items: items.map((item) => ({
                        kind: item.kind,
                        sourceUrl: item.url,
                        posterUrl:
                            item.kind === "video" ? item.posterUrl : null,
                        aspectRatio: item.aspectRatio,
                    })),
                };
            },
            xArticleMedia: async ({ userId }, payload) => {
                const body = xMediaId.parse(payload);
                const media = await this.#media.xMedia(
                    userId,
                    body.id,
                    body.postId,
                );
                return {
                    sourceUrl: media.url,
                    posterUrl: media.posterUrl,
                    aspectRatio: media.aspectRatio,
                };
            },

            summarizeArticle: async ({ userId }, payload) => {
                const { id, promptId, regenerate } = summary.parse(payload);
                return requireResource(
                    await ai.summarizeArticle(userId, id, promptId, regenerate),
                    "Article",
                );
            },
            translateArticle: async ({ userId }, payload) => {
                const { id, sourceKind } = translation.parse(payload);
                return requireResource(
                    await ai.translateArticle(userId, id, sourceKind),
                    "Article",
                );
            },
            updateAiFeature: ({ userId }, payload) => {
                const { feature, input } = aiFeature.parse(payload);
                return ai.setFeatureSetting(
                    userId,
                    feature,
                    input.provider,
                    input.model,
                );
            },
            saveAiProviderKey: ({ userId }, payload) => {
                const { provider, apiKey } = providerKey.parse(payload);
                return ai.setApiKey(userId, provider, apiKey);
            },
            deleteAiProviderKey: ({ userId }, payload) =>
                ai.deleteApiKey(userId, aiProvider.parse(payload).provider),
        };
    }

    validRequest(value: unknown): value is UntrustedApiRequest {
        return (
            typeof value === "object" &&
            value !== null &&
            "operation" in value &&
            typeof value.operation === "string" &&
            Object.hasOwn(this.#handlers, value.operation)
        );
    }

    async invoke<K extends ApiOperation>(
        request: UntrustedApiRequest & { operation: K },
    ): Promise<ApiOutput<K>> {
        const { database } = this.services;
        const activityAt = new Date().toISOString();
        database.auth.touchUserActivity(
            LOCAL_USER_ID,
            activityAt,
            accountActivityTouchBefore(activityAt),
        );
        return this.#handlers[request.operation](
            {
                userId: LOCAL_USER_ID,
                changed: () => database.readers.publish(LOCAL_USER_ID),
            },
            request.payload,
        );
    }

    snapshot(id: string): string {
        return this.services.webFeedService.snapshot(String(LOCAL_USER_ID), id);
    }

    telegramPreviewUrl(articleId: number): Promise<string> {
        return this.#media.telegramPreviewUrl(LOCAL_USER_ID, articleId);
    }
}
