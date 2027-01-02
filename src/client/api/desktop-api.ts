import { ApiError } from "../../shared/api/error.js";
import type {
    ApiInput,
    ApiOperation,
    ApiOutput,
    ApiRequest,
} from "../../shared/api/operations.js";
import {
    DESKTOP_USER,
    type DesktopResponse,
    type FeedfoldDesktopBridge,
} from "../../shared/desktop.js";
import type { ApiRequestOptions, ApiRuntime } from "./api-contract.js";

function value<T>(response: DesktopResponse<T>): T {
    if (!response.ok) {
        const { message, status, code } = response.error;
        throw new ApiError(message, status, code);
    }
    return response.value;
}

export function desktopRuntime(bridge: FeedfoldDesktopBridge): ApiRuntime {
    return {
        startupAccountId: () => DESKTOP_USER.id,
        async request<K extends ApiOperation>(
            operation: K,
            payload: ApiInput<NoInfer<K>>,
            options?: ApiRequestOptions,
        ): Promise<ApiOutput<K>> {
            const signal = options?.signal;
            signal?.throwIfAborted();
            const result = bridge
                .invoke<K>({ operation, payload } as ApiRequest<K>)
                .then(value);
            if (!signal) {
                return result;
            }
            // Electron cannot cancel an IPC message once the main process receives it.
            return new Promise((resolve, reject) => {
                const abort = () => reject(signal.reason);
                signal.addEventListener("abort", abort, { once: true });
                void result
                    .then(resolve, reject)
                    .finally(() => signal.removeEventListener("abort", abort));
            });
        },
        subscribeReaderDataInvalidations(listener) {
            const invalidate = () => listener("change");
            const unsubscribe = bridge.onDataChanged(invalidate);
            queueMicrotask(invalidate);
            return unsubscribe;
        },
        async exportOpml() {
            value(await bridge.exportOpml());
        },
    };
}
