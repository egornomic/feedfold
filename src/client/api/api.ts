import { desktopBridge as bridge } from "../platform/desktop.js";
import { type ApiRuntime, createApiClient } from "./api-client.js";
import { browserRuntime } from "./browser-api.js";
import { desktopRuntime } from "./desktop-api.js";
import { httpRequest } from "./http-request.js";

const runtime: ApiRuntime = bridge
    ? desktopRuntime(bridge)
    : browserRuntime(httpRequest);

export const api = createApiClient({
    ...runtime,
    subscribeReaderDataInvalidations(listener) {
        const lifecycle = new AbortController();
        const { signal } = lifecycle;
        const unsubscribe = runtime.subscribeReaderDataInvalidations(
            (reason) => {
                if (!signal.aborted) {
                    listener(reason);
                }
            },
        );
        window.addEventListener("online", () => listener("change"), { signal });
        document.addEventListener(
            "visibilitychange",
            () => {
                if (document.visibilityState === "visible") {
                    listener("change");
                }
            },
            { signal },
        );
        return () => {
            lifecycle.abort();
            unsubscribe();
        };
    },
});
