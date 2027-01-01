import { z } from "zod";
import { accountActivityTouchBefore } from "../server/account-activity.js";
import { applicationError } from "../server/application-error.js";
import { ApplicationApiError, requireResource } from "../server/errors.js";
import {
    bootstrap,
    byId,
    libraryOperations,
    type Operations,
} from "../server/library.js";
import type { ApplicationServices } from "../server/runtime/application-runtime.js";
import { resourceId as id, inputs } from "../shared/api/inputs.js";
import type {
    ApiOperation,
    ApiOutput,
    ApiRequest,
} from "../shared/api/operations.js";
import type { DesktopResponse } from "../shared/desktop.js";
import { UNAVAILABLE_YOUTUBE } from "../shared/youtube.js";

function macOsAuthentication(): never {
    throw new ApplicationApiError(
        400,
        "Account authentication is managed by macOS.",
    );
}

const LOCAL_USER_ID = 1;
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

const xMediaId = byId.extend({ postId: inputs.xPostId });
const summary = inputs.summarizeArticle.extend({ id });
const translation = inputs.translateArticle.extend({ id });
const providerKey = inputs.saveAiProviderKey.extend({
    provider: inputs.aiProvider,
});
const aiProvider = z.strictObject({ provider: inputs.aiProvider });

export function desktopError(error: unknown): DesktopResponse<never> {
    const known = applicationError(error);
    if (known) {
        return { ok: false, error: known };
    }
    console.error("feedfold desktop request failed");
    return {
        ok: false,
        error: {
            message: "feedfold could not complete the request. Try again.",
            status: 500,
            code: null,
        },
    };
}

export class DesktopApi {
    readonly #handlers: Operations;

    constructor(private readonly services: ApplicationServices) {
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
            youtubeStatus: () => UNAVAILABLE_YOUTUBE,
            connectYouTube: macOsAuthentication,
            disconnectYouTube: macOsAuthentication,

            bootstrap: ({ userId }) => bootstrap(services, userId),
            telegramArticleMedia: async ({ userId }, payload) => {
                const body = byId.parse(payload);
                const items = await services.mediaService.telegramItems(
                    userId,
                    body.id,
                );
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
                const media = await services.mediaService.xMedia(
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
            updateAiModel: ({ userId }, payload) => {
                const { provider, model } = inputs.updateAiModel.parse(payload);
                return ai.models.setModel(userId, provider, model);
            },
            saveAiProviderKey: ({ userId }, payload) => {
                const { provider, apiKey } = providerKey.parse(payload);
                return ai.models.setApiKey(userId, provider, apiKey);
            },
            deleteAiProviderKey: ({ userId }, payload) =>
                ai.models.deleteApiKey(
                    userId,
                    aiProvider.parse(payload).provider,
                ),
        };
    }

    onDataChanged(listener: () => void) {
        return this.services.database.readers.subscribe(
            LOCAL_USER_ID,
            listener,
        );
    }

    invoke<K extends ApiOperation>(
        request: ApiRequest<K>,
    ): Promise<DesktopResponse<ApiOutput<K>>>;
    invoke(request: unknown): Promise<DesktopResponse>;
    async invoke(request: unknown): Promise<DesktopResponse> {
        if (!this.validRequest(request)) {
            return desktopError(
                new ApplicationApiError(400, "The desktop request is invalid."),
            );
        }
        try {
            const { database } = this.services;
            const activityAt = new Date().toISOString();
            database.auth.touchUserActivity(
                LOCAL_USER_ID,
                activityAt,
                accountActivityTouchBefore(activityAt),
            );
            const value = await this.#handlers[request.operation](
                {
                    userId: LOCAL_USER_ID,
                    changed: () => database.readers.publish(LOCAL_USER_ID),
                },
                request.payload,
            );
            return { ok: true, value };
        } catch (error) {
            return desktopError(error);
        }
    }

    private validRequest(value: unknown): value is UntrustedApiRequest {
        return (
            typeof value === "object" &&
            value !== null &&
            "operation" in value &&
            typeof value.operation === "string" &&
            Object.hasOwn(this.#handlers, value.operation)
        );
    }

    snapshot(id: string): string {
        return this.services.webFeedService.snapshot(LOCAL_USER_ID, id);
    }

    telegramPreviewUrl(articleId: number): Promise<string> {
        return this.services.mediaService.telegramPreviewUrl(
            LOCAL_USER_ID,
            articleId,
        );
    }
}
