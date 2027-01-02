import { createApiClient } from "../client/api/api-client.js";
import { downloadOpml } from "../client/platform/opml.js";
import type { DemoStore } from "./store.js";

export function createDemoClient(store: DemoStore, fileName: string) {
    return createApiClient({
        startupAccountId: () => store.invoke("session", undefined).user.id,
        async request(operation, payload, init) {
            // Let a navigation cancel the request before changing the demo data.
            await Promise.resolve();
            init?.signal?.throwIfAborted();
            return store.invoke(operation, payload);
        },
        subscribeReaderDataInvalidations(listener) {
            let active = true;
            queueMicrotask(() => {
                if (active) {
                    listener("change");
                }
            });
            return () => {
                active = false;
            };
        },
        async exportOpml(): Promise<void> {
            downloadOpml(store.invoke("exportOpml", undefined), fileName);
        },
    });
}
