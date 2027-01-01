import type { AiProvider, AiSettings } from "../../shared/ai.js";
import type {
    ApiInput,
    ApiOperation,
    ApiOutput,
} from "../../shared/api/operations.js";
import type { BootstrapData } from "../../shared/types.js";
import { appUrl } from "../platform/app-url.js";
import { storageArea, storeItem } from "../platform/browser-storage.js";
import {
    aiDevice,
    decryptAiKey,
    encryptAiKey,
    forgetAiDevice,
} from "./ai-vault.js";
import {
    type ApiRequestOptions,
    type ApiRuntime,
    readerApi,
} from "./api-client.js";
import { ApiError } from "./api-contract.js";
import { browserRequests } from "./browser-requests.js";
import type { httpRequest } from "./http-request.js";
import { subscribeToReader } from "./reader-events.js";

const STARTUP_ACCOUNT = "feedfold-startup-account";
export function forgetStartupAccount() {
    storageArea("localStorage")?.removeItem(STARTUP_ACCOUNT);
}

interface StartupRead {
    accountId: string;
    version: () => Promise<string | undefined>;
}

export function browserRuntime(send: typeof httpRequest): ApiRuntime {
    // The server omits this tab's own edits from its update stream.
    const tabId = Math.random().toString(36).slice(2);
    let session: ApiOutput<"session"> | undefined;

    async function request<K extends ApiOperation>(
        operation: K,
        payload: ApiInput<NoInfer<K>>,
        options?: ApiRequestOptions,
        startup?: StartupRead,
    ): Promise<ApiOutput<K>> {
        const {
            path,
            method,
            body: requestBody,
        } = browserRequests[operation](payload);
        let body = requestBody;
        const aiProvider = options?.aiProvider;
        const account = startup?.accountId ?? session?.user.id;
        const endSession =
            operation === "logout" || operation === "deleteAccount";
        // Opening the AI vault would put an IndexedDB transaction in front
        // of every feed and article request.
        const needsDevice =
            endSession ||
            operation === "bootstrap" ||
            operation === "updateAiModel" ||
            operation === "saveAiProviderKey" ||
            operation === "deleteAiProviderKey" ||
            aiProvider != null;
        const device =
            account && needsDevice
                ? await aiDevice(account).catch(() => null)
                : null;
        const headers = new Headers({ "X-Feedfold-Reader": tabId });
        if (account) {
            headers.set("X-Feedfold-Account", account);
        }
        if (device) {
            headers.set("X-Feedfold-Device", device.id);
        }

        if (operation === "saveAiProviderKey") {
            if (!device || !account) {
                throw new Error(
                    "Secure key storage is unavailable in this browser. " +
                        "Use HTTPS and allow site storage.",
                );
            }
            const { provider, apiKey } = payload as {
                provider: AiProvider;
                apiKey: string;
            };
            const encryptedApiKey = await encryptAiKey(
                device,
                account,
                provider,
                apiKey.trim(),
            );
            body = { encryptedApiKey };
        }

        if (
            (operation === "summarizeArticle" ||
                operation === "translateArticle") &&
            aiProvider &&
            device &&
            account
        ) {
            const { encryptedApiKey } = await send<{
                encryptedApiKey: string | null;
            }>(`/api/ai/providers/${aiProvider}/key`, { headers });
            if (encryptedApiKey) {
                const apiKey = await decryptAiKey(
                    device,
                    account,
                    aiProvider,
                    encryptedApiKey,
                );
                body = {
                    ...body,
                    credential: { provider: aiProvider, apiKey },
                };
            }
        }

        let result: ApiOutput<K>;
        try {
            result = await send<ApiOutput<K>>(
                path,
                {
                    method,
                    headers,
                    signal: options?.signal ?? null,
                    body: body === undefined ? null : JSON.stringify(body),
                },
                startup?.version,
            );
        } catch (error) {
            if (
                operation === "session" &&
                error instanceof ApiError &&
                error.status === 401
            ) {
                session = undefined;
                forgetStartupAccount();
            }
            throw error;
        }
        if (result && typeof result === "object" && "readerVersion" in result) {
            session = result;
            storeItem(
                storageArea("localStorage"),
                STARTUP_ACCOUNT,
                result.user.id,
            );
        }
        if (!device && operation === "bootstrap") {
            (result as BootstrapData).aiSettings.credentialStorageAvailable =
                false;
        } else if (
            !device &&
            ["updateAiModel", "deleteAiProviderKey"].includes(operation)
        ) {
            (result as AiSettings).credentialStorageAvailable = false;
        }
        // A request for fresh verification leaves the current account and its keys intact.
        if (endSession) {
            session = undefined;
            forgetStartupAccount();
            if (device && account) {
                await forgetAiDevice(account);
            }
        }

        return result;
    }

    return {
        request,
        startupReader(verifiedUser) {
            const accountId =
                storageArea("localStorage")?.getItem(STARTUP_ACCOUNT);
            if (!accountId) {
                return null;
            }
            // The cached public ID is only a hint. Check it before accepting
            // data for a previously signed-in account.
            const startup = {
                accountId,
                async version() {
                    if ((await verifiedUser).id !== accountId) {
                        throw new DOMException(
                            "The account changed.",
                            "AbortError",
                        );
                    }
                    return session?.readerVersion;
                },
            };
            return {
                accountId,
                reader: readerApi((operation, payload, options) =>
                    request(operation, payload, options, startup),
                ),
            };
        },
        subscribeReaderDataInvalidations(listener) {
            return subscribeToReader(tabId, session?.readerVersion, listener);
        },
        async exportOpml() {
            window.location.assign(appUrl("/api/opml/export"));
        },
    };
}
