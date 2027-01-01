import type { AiProvider, AiSettings } from "../shared/ai.js";
import type {
    ApiInput,
    ApiOperation,
    ApiOutput,
} from "../shared/api/operations.js";
import {
    applySettings,
    changedSummaryPromptIds,
    PROMPT_CONFLICT,
} from "../shared/settings.js";
import { UNAVAILABLE_YOUTUBE } from "../shared/youtube.js";
import { demoArticles } from "./articles.js";
import type { DemoHandlers } from "./data.js";
import { demoSubscriptions } from "./feeds.js";
import { createDemoData } from "./fixtures.js";
import { demoRules } from "./rules.js";

function accountManagementUnavailable(): never {
    throw new Error("Account management is unavailable in the demo.");
}

export class DemoStore {
    private readonly handlers: DemoHandlers;

    constructor(now = new Date(), data = createDemoData(now)) {
        const rules = demoRules(data);
        const reader = demoArticles(data, now, rules);

        function setProviderConfigured(
            providerId: AiProvider,
            configured: boolean,
        ): AiSettings {
            const provider = data.aiSettings.providers.find(
                (option) => option.id === providerId,
            );
            if (provider) {
                provider.configured = configured;
            }
            return data.aiSettings;
        }

        this.handlers = {
            session: () => data.account.session,
            login: () => data.account.session,
            register: () => data.account.session,
            authConfig: () => data.account.authConfig,
            invitations: () => data.account.invitations,
            passkeys: () => data.account.passkeys,
            logout: () => undefined,
            deleteAccount: () => undefined,
            createInvitation: accountManagementUnavailable,
            revokeInvitation: accountManagementUnavailable,
            changePassword: accountManagementUnavailable,
            removePassword: accountManagementUnavailable,
            passkeySignupOptions: accountManagementUnavailable,
            completePasskeySignup: accountManagementUnavailable,
            stepUpPassword: accountManagementUnavailable,
            stepUpPasskeyOptions: accountManagementUnavailable,
            stepUpPasskey: accountManagementUnavailable,
            passkeyRegistrationOptions: accountManagementUnavailable,
            registerPasskey: accountManagementUnavailable,
            renamePasskey: accountManagementUnavailable,
            deletePasskey: accountManagementUnavailable,
            passkeyAuthenticationOptions: accountManagementUnavailable,
            passkeyLogin: accountManagementUnavailable,
            youtubeStatus: () => UNAVAILABLE_YOUTUBE,
            connectYouTube: accountManagementUnavailable,
            disconnectYouTube: accountManagementUnavailable,

            ...reader.handlers,
            ...demoSubscriptions(data, rules, reader),
            ...rules.handlers,
            updateSettings: (input) => {
                const next = applySettings(data.settings, input);
                if (!next) {
                    throw new Error(PROMPT_CONFLICT);
                }
                const changed = changedSummaryPromptIds(data.settings, next);
                for (const article of data.articles) {
                    if (
                        article.aiSummary &&
                        changed.has(article.aiSummary.promptId)
                    ) {
                        article.aiSummary = null;
                    }
                }
                data.settings = next;
                return next;
            },
            updateAiModel: (input) => {
                const provider = data.aiSettings.providers.find(
                    (option) => option.id === input.provider,
                );
                data.aiSettings.features.articleSummary = {
                    provider: input.provider,
                    model: input.model ?? provider?.defaultModel ?? "demo",
                };
                return data.aiSettings;
            },
            saveAiProviderKey: ({ provider }) =>
                setProviderConfigured(provider, true),
            deleteAiProviderKey: ({ provider }) =>
                setProviderConfigured(provider, false),
        };
    }

    invoke<K extends ApiOperation>(
        operation: K,
        payload: ApiInput<NoInfer<K>>,
    ): ApiOutput<K> {
        // Match the data isolation of an HTTP request or desktop IPC.
        return structuredClone(
            this.handlers[operation](structuredClone(payload)),
        );
    }
}
