import type {
    ApiInput,
    ApiOperation,
    ApiOutput,
} from "../../shared/api/operations.js";
import { assert } from "../../shared/assert.js";
import type { SessionResponse } from "../../shared/auth.js";
import { storageArea, storeItem } from "../platform/browser-storage.js";
import { downloadOpml } from "../platform/opml.js";
import { aiDevice, forgetAiDevice } from "./ai-vault.js";
import { type ApiRuntime, readerApi } from "./api-client.js";
import {
    ApiError,
    type ApiRequestOptions,
    AUTH_REQUIRED_EVENT,
} from "./api-contract.js";
import { browserRequests } from "./browser-requests.js";
import { type BrowserFetch, httpRequest } from "./http-request.js";
import { subscribeToReader } from "./reader-events.js";

const STARTUP_ACCOUNT = "feedfold-startup-account";
function startupAccountId() {
    return storageArea("localStorage")?.getItem(STARTUP_ACCOUNT) ?? null;
}

export function forgetStartupAccount(accountId?: string) {
    const storage = storageArea("localStorage");
    if (!accountId || storage?.getItem(STARTUP_ACCOUNT) === accountId) {
        storage?.removeItem(STARTUP_ACCOUNT);
    }
}

interface StartupRead {
    accountId: string;
    version: () => Promise<string | undefined>;
}

export function browserRuntime(fetcher: BrowserFetch = fetch): ApiRuntime {
    // The server omits this tab's own edits from its update stream.
    const tabId = Math.random().toString(36).slice(2);
    let session: SessionResponse | undefined;
    let requests = new AbortController();

    function clearSession() {
        forgetStartupAccount(session?.user.id);
        requests.abort();
        requests = new AbortController();
        session = undefined;
    }

    async function request<K extends ApiOperation>(
        operation: K,
        payload: ApiInput<NoInfer<K>>,
        options?: ApiRequestOptions,
        startup?: StartupRead,
    ): Promise<ApiOutput<K>> {
        const aiProvider = options?.aiProvider;
        // A late response from a previous login must never change the next reader's data.
        const signal = options?.signal
            ? AbortSignal.any([requests.signal, options.signal])
            : requests.signal;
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

        const http = { fetcher, headers, signal };
        const keys =
            device && account
                ? { device, account, provider: aiProvider ?? null, http }
                : null;
        let result: ApiOutput<K>;
        try {
            const message = await browserRequests[operation](payload, keys);
            result = await httpRequest<ApiOutput<K>>(
                http,
                message,
                startup?.version,
            );
            signal.throwIfAborted();
        } catch (error) {
            signal.throwIfAborted();
            if (
                !startup &&
                error instanceof ApiError &&
                error.code === "SESSION_REQUIRED"
            ) {
                const expired = session && operation !== "logout";
                clearSession();
                if (expired && typeof window !== "undefined") {
                    window.dispatchEvent(new window.Event(AUTH_REQUIRED_EVENT));
                }
            }
            throw error;
        }
        if (result && typeof result === "object" && "readerVersion" in result) {
            if (session) {
                clearSession();
            }
            session = result;
            storeItem(
                storageArea("localStorage"),
                STARTUP_ACCOUNT,
                result.user.id,
            );
        }
        // A request for fresh verification leaves the current account and its keys intact.
        if (endSession) {
            clearSession();
            if (device && account) {
                await forgetAiDevice(account);
            }
        }

        return result;
    }

    return {
        request,
        startupAccountId,
        startupReader(verifiedUser) {
            const accountId = startupAccountId();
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
            assert(session, "Reader updates require a signed-in account");
            return subscribeToReader(tabId, session, listener);
        },
        async exportOpml() {
            downloadOpml(await request("exportOpml", undefined));
        },
    };
}
