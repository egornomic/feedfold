import type {
    ApiInput,
    ApiOperation,
    ApiOutput,
} from "../../shared/api/operations.js";
import { invokeDesktop, isDesktopApp } from "../platform/desktop.js";
import {
    type ApiRequestOptions,
    createApiClient,
    type ReaderDataInvalidation,
    readerApi,
} from "./api-client.js";
import { ApiError, appUrl } from "./api-contract.js";
import { createBrowserRequest, readerTabId } from "./browser-api.js";
import { httpRequest } from "./http-request.js";

export type {
    FeedInput,
    FeedUpdateInput,
    FolderInput,
    RuleInput,
} from "./api-contract.js";
export {
    ApiError,
    AUTH_REQUIRED_EVENT,
    appUrl,
    errorMessage,
} from "./api-contract.js";

const STARTUP_ACCOUNT = "feedfold-startup-account";
const browserRequest = createBrowserRequest(httpRequest);

let sessionVersion: string | undefined;
const STREAM_RECONNECT_DELAY_MS = 5_000;

export const api = createApiClient({
    startupReader(session) {
        const accountId =
            !isDesktopApp() && localStorage.getItem(STARTUP_ACCOUNT);
        if (!accountId) {
            return null;
        }
        // A cached public ID is only a hint. Check the session before accepting
        // either the data or a 401 for a previously signed-in account.
        const startupVersion = async () => {
            if ((await session).id !== accountId) {
                throw new DOMException("The account changed.", "AbortError");
            }
            return sessionVersion;
        };
        const request = createBrowserRequest(
            (path, init) => httpRequest(path, init, startupVersion),
            accountId,
        );
        return { accountId, reader: readerApi(request) };
    },
    async request<K extends ApiOperation>(
        operation: K,
        payload: ApiInput<NoInfer<K>>,
        options?: ApiRequestOptions,
    ): Promise<ApiOutput<K>> {
        if (!isDesktopApp()) {
            if (operation === "logout" || operation === "deleteAccount") {
                localStorage.removeItem(STARTUP_ACCOUNT);
            }
            try {
                const result = await browserRequest<K>(
                    operation,
                    payload,
                    options,
                );
                if (
                    result &&
                    typeof result === "object" &&
                    "readerVersion" in result
                ) {
                    sessionVersion = result.readerVersion;
                    localStorage.setItem(STARTUP_ACCOUNT, result.user.id);
                }
                return result;
            } catch (error) {
                if (
                    operation === "session" &&
                    error instanceof ApiError &&
                    error.status === 401
                ) {
                    localStorage.removeItem(STARTUP_ACCOUNT);
                }
                throw error;
            }
        }
        try {
            const promise = invokeDesktop<K>(operation, payload);
            const signal = options?.signal;
            if (!signal) {
                return await promise;
            }
            if (signal.aborted) {
                throw new DOMException(
                    "The request was aborted.",
                    "AbortError",
                );
            }
            return await new Promise<ApiOutput<K>>((resolve, reject) => {
                const abort = () =>
                    reject(
                        new DOMException(
                            "The request was aborted.",
                            "AbortError",
                        ),
                    );
                signal.addEventListener("abort", abort, { once: true });
                void promise
                    .then(resolve, reject)
                    .finally(() => signal.removeEventListener("abort", abort));
            });
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") {
                throw error;
            }
            const desktopError = error as Error & {
                status?: number;
                code?: string | null;
            };
            throw new ApiError(
                desktopError.message,
                desktopError.status ?? 500,
                desktopError.code ?? null,
            );
        }
    },
    subscribeReaderDataInvalidations(
        listener: (reason: ReaderDataInvalidation) => void,
    ): () => void {
        let active = true;
        const invalidate = () => {
            if (active) {
                listener("change");
            }
        };
        const bridge = window.feedfoldDesktop;
        const unsubscribe = bridge
            ? (() => {
                  const unsubscribe = bridge.onDataChanged(invalidate);
                  queueMicrotask(invalidate);
                  return unsubscribe;
              })()
            : (() => {
                  let connectedBefore = false;
                  let stream:
                      | { phase: "open"; events: EventSource }
                      | {
                            phase: "waiting";
                            reconnect: ReturnType<typeof setTimeout>;
                        };
                  const connect = () => {
                      const events = new EventSource(
                          appUrl(`/api/refresh/events?reader=${readerTabId}`),
                          {
                              withCredentials: true,
                          },
                      );
                      stream = { phase: "open", events };
                      events.addEventListener("connected", (event) => {
                          // Only reconcile startup if something changed between
                          // checking the session and subscribing to updates.
                          if (
                              active &&
                              (connectedBefore || sessionVersion !== event.data)
                          ) {
                              listener(
                                  connectedBefore ? "change" : "connected",
                              );
                          }
                          connectedBefore = true;
                      });
                      events.addEventListener("message", invalidate);
                      events.addEventListener("article", (event) => {
                          if (active) {
                              listener(
                                  JSON.parse(
                                      event.data,
                                  ) as ApiInput<"updateArticleState">,
                              );
                          }
                      });
                      events.addEventListener("error", () => {
                          invalidate();
                          // Browsers stop retrying after an error response,
                          // such as a proxy's during a restart.
                          if (events.readyState === EventSource.CLOSED) {
                              stream = {
                                  phase: "waiting",
                                  reconnect: setTimeout(
                                      connect,
                                      STREAM_RECONNECT_DELAY_MS,
                                  ),
                              };
                          }
                      });
                  };
                  connect();
                  return () => {
                      if (stream.phase === "waiting") {
                          clearTimeout(stream.reconnect);
                      } else {
                          stream.events.close();
                      }
                  };
              })();

        const reconcileVisible = () => {
            if (document.visibilityState === "visible") {
                invalidate();
            }
        };
        window.addEventListener("online", invalidate);
        document.addEventListener("visibilitychange", reconcileVisible);

        return () => {
            if (!active) {
                return;
            }
            active = false;
            unsubscribe();
            window.removeEventListener("online", invalidate);
            document.removeEventListener("visibilitychange", reconcileVisible);
        };
    },
    async exportOpml(): Promise<void> {
        const bridge = window.feedfoldDesktop;
        if (!bridge) {
            window.location.assign(appUrl("/api/opml/export"));
            return;
        }
        const response = await bridge.exportOpml();
        if (!response.ok) {
            throw new ApiError(
                response.error.message,
                response.error.status,
                response.error.code,
            );
        }
    },
});
