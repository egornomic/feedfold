import { appUrl } from "../platform/app-url.js";
import { ApiError, AUTH_REQUIRED_EVENT } from "./api-contract.js";

export async function httpRequest<T>(
    path: string,
    init?: RequestInit,
    startupVersion?: () => Promise<string | undefined>,
): Promise<T> {
    const headers = new Headers(init?.headers);
    if (init?.body && !(init.body instanceof FormData)) {
        headers.set("Content-Type", "application/json");
    }

    const response = await fetch(appUrl(path), {
        ...init,
        headers,
        credentials: "same-origin",
    }).catch((cause: unknown) => {
        if (cause instanceof TypeError) {
            throw new TypeError("Check your connection and try again.", {
                cause,
            });
        }
        throw cause;
    });
    if (!response.ok) {
        let message = `The request failed with HTTP ${response.status}. Try again.`;
        let code: string | null = null;
        let operationId: string | null = null;
        try {
            const body = (await response.json()) as {
                error?: string;
                message?: string;
                code?: string;
                operationId?: string;
            };
            message = body.error ?? body.message ?? message;
            code = body.code ?? null;
            operationId = body.operationId ?? null;
        } catch {
            // The status code still gives the user a useful error when no JSON body exists.
        }
        if (
            response.status === 401 &&
            !startupVersion &&
            !path.startsWith("/api/auth/") &&
            typeof window !== "undefined"
        ) {
            window.dispatchEvent(new window.Event(AUTH_REQUIRED_EVENT));
        }
        throw new ApiError(message, response.status, code, operationId);
    }

    if (response.status === 204) {
        return undefined as T;
    }
    const data = (await response.json()) as T;
    if (
        startupVersion &&
        (await startupVersion()) !==
            response.headers.get("X-Feedfold-Reader-Version")
    ) {
        // This read preceded a change that the update stream will not replay.
        return httpRequest<T>(path, init);
    }
    return data;
}
