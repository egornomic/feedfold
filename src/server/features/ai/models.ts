import {
    AI_PROVIDER_LABELS,
    type AiModelSelection,
    type AiProvider,
    type AiRequestCredential,
    type AiSettings,
    YOUTUBE_SUMMARY_PROVIDER,
} from "../../../shared/ai.js";
import type { QuotaService } from "../../quota.js";
import type { CredentialCipherLike } from "./credential-cipher.js";
import { AiError } from "./errors.js";
import { createAiProviders } from "./providers.js";
import type { AiRepository } from "./repository.js";
import type {
    AiGenerationResult,
    AiProviderAdapter,
    TextRequest,
} from "./types.js";

const DESKTOP_DEVICE = "desktop";
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const VIDEO_REQUEST_TIMEOUT_MS = 240_000;

export class AiModels {
    constructor(
        private readonly repository: AiRepository,
        private readonly quotas: QuotaService,
        private readonly cipher: CredentialCipherLike | null,
        private readonly providers: ReadonlyMap<
            AiProvider,
            AiProviderAdapter
        > = createAiProviders(),
    ) {}

    private selection(userId: number): AiModelSelection | null {
        const selected = this.repository.selectedModel(userId);
        return selected?.model.trim() && this.providers.has(selected.provider)
            ? selected
            : null;
    }

    getSettings(
        userId: number,
        deviceId: string | null = DESKTOP_DEVICE,
    ): AiSettings {
        const configured = new Set(
            deviceId
                ? this.repository.listConfiguredAiProviders(userId, deviceId)
                : [],
        );
        return {
            credentialStorageAvailable:
                deviceId === DESKTOP_DEVICE
                    ? this.cipher !== null
                    : deviceId !== null,
            providers: [...this.providers.values()].map(
                ({ id, defaultModel }) => ({
                    id,
                    label: AI_PROVIDER_LABELS[id],
                    configured: configured.has(id),
                    defaultModel,
                }),
            ),
            features: { articleSummary: this.selection(userId) },
        };
    }

    setModel(
        userId: number,
        provider: AiProvider,
        model?: string,
        deviceId?: string | null,
    ): AiSettings {
        const adapter = this.provider(provider);
        this.repository.setModel(userId, {
            provider,
            model: model?.trim() || adapter.defaultModel,
        });
        return this.getSettings(userId, deviceId);
    }

    setApiKey(
        userId: number,
        provider: AiProvider,
        apiKey: string,
    ): AiSettings {
        const cipher = this.cipher;
        if (!cipher) {
            throw new AiError(
                "AI_CREDENTIAL_STORAGE_UNAVAILABLE",
                503,
                "Secure API-key storage is unavailable on this Mac.",
            );
        }
        const encrypted = cipher.encrypt(userId, provider, apiKey.trim());
        this.repository.setEncryptedAiCredential(
            userId,
            provider,
            encrypted,
            DESKTOP_DEVICE,
        );
        return this.getSettings(userId);
    }

    setBrowserKey(
        userId: number,
        deviceId: string,
        provider: AiProvider,
        encryptedApiKey: string,
    ): AiSettings {
        this.repository.setEncryptedAiCredential(
            userId,
            provider,
            encryptedApiKey,
            deviceId,
        );
        return this.getSettings(userId, deviceId);
    }

    browserKey(
        userId: number,
        deviceId: string,
        provider: AiProvider,
    ): string | null {
        return this.repository.getEncryptedAiCredential(
            userId,
            provider,
            deviceId,
        );
    }

    deleteApiKey(
        userId: number,
        provider: AiProvider,
        deviceId = DESKTOP_DEVICE,
    ): AiSettings {
        this.repository.deleteAiCredential(userId, provider, deviceId);
        return this.getSettings(userId, deviceId);
    }

    private provider(id: AiProvider) {
        const provider = this.providers.get(id);
        if (!provider) {
            throw new AiError(
                "AI_NOT_CONFIGURED",
                422,
                "Choose an AI provider in Settings.",
            );
        }
        return provider;
    }

    private apiKey(
        userId: number,
        provider: AiProvider,
        credential?: AiRequestCredential,
    ) {
        if (credential?.provider === provider) {
            return credential.apiKey;
        }
        if (!this.cipher) {
            return null;
        }
        const encrypted = this.repository.getEncryptedAiCredential(
            userId,
            provider,
            DESKTOP_DEVICE,
        );
        return encrypted
            ? this.cipher.decrypt(userId, provider, encrypted)
            : null;
    }

    async generate(
        userId: number,
        request: TextRequest,
        credential?: AiRequestCredential,
    ): Promise<AiGenerationResult & AiModelSelection> {
        const selected = this.selection(userId);
        const id = request.videoUrl
            ? YOUTUBE_SUMMARY_PROVIDER
            : selected?.provider;
        if (!id) {
            throw new AiError(
                "AI_NOT_CONFIGURED",
                422,
                "Choose an AI provider and model in Settings, then try again.",
            );
        }
        const provider = this.provider(id);
        const model =
            selected?.provider === id ? selected.model : provider.defaultModel;
        const apiKey = this.apiKey(userId, id, credential);
        if (!apiKey) {
            throw new AiError(
                "AI_KEY_MISSING",
                422,
                request.videoUrl
                    ? `Add a ${AI_PROVIDER_LABELS[id]} API key in Settings to summarize YouTube videos.`
                    : `Add an API key for ${AI_PROVIDER_LABELS[id]} on this device in Settings, then try again.`,
            );
        }
        const result = await this.quotas.runOutbound(() =>
            provider.generateText({
                apiKey,
                model,
                ...request,
                signal: AbortSignal.timeout(
                    request.videoUrl
                        ? VIDEO_REQUEST_TIMEOUT_MS
                        : DEFAULT_REQUEST_TIMEOUT_MS,
                ),
            }),
        );
        return { ...result, provider: id, model };
    }
}
