import { OPML_MEDIA_TYPE } from "../../shared/opml.js";
import { appUrl } from "../platform/app-url.js";
import { ApiError } from "./api-contract.js";

export type BrowserFetch = (
    url: string,
    init: RequestInit,
) => Promise<Response>;

export async function httpRequest<T>(
    fetcher: BrowserFetch,
    path: string,
    init: RequestInit,
    startupVersion?: () => Promise<string | undefined>,
): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body) {
        headers.set("Content-Type", "application/json");
    }

    const response = await fetcher(appUrl(path), {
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
        throw new ApiError(message, response.status, code, operationId);
    }

    if (response.status === 204) {
        return undefined as T;
    }
    if (response.headers.get("Content-Type")?.startsWith(OPML_MEDIA_TYPE)) {
        return (await response.text()) as T;
    }
    const data = (await response.json()) as T;
    if (
        startupVersion &&
        (await startupVersion()) !==
            response.headers.get("X-Feedfold-Reader-Version")
    ) {
        // This read preceded a change that the update stream will not replay.
        return httpRequest<T>(fetcher, path, init);
    }
    return data;
}
