import { ApiError } from "../../shared/api/error.js";
import { OPML_MEDIA_TYPE } from "../../shared/opml.js";
import { appUrl } from "../platform/app-url.js";

export type BrowserFetch = (
    url: string,
    init: RequestInit,
) => Promise<Response>;

export type BrowserRequest = {
    path: string;
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    body?: object | undefined;
};

export interface BrowserHttp {
    fetcher: BrowserFetch;
    headers: Headers;
    signal: AbortSignal;
}

export async function httpRequest<T>(
    http: BrowserHttp,
    request: BrowserRequest,
    startupVersion?: () => Promise<string | undefined>,
): Promise<T> {
    const { method, path, body } = request;
    const { fetcher, signal } = http;
    const headers = new Headers(http.headers);
    if (body !== undefined) {
        headers.set("Content-Type", "application/json");
    }

    const response = await fetcher(appUrl(path), {
        signal,
        method,
        body: body === undefined ? null : JSON.stringify(body),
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
        return httpRequest<T>(http, request);
    }
    return data;
}
