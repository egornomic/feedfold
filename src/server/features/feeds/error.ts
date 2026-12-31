import type { FeedErrorKind } from "../../../shared/types.js";
import { ApplicationApiError } from "../../errors.js";

export class FeedReadError extends Error {
    constructor(
        message: string,
        readonly kind: FeedErrorKind,
        readonly httpStatus: number | null = null,
        options?: ErrorOptions,
    ) {
        super(message, options);
        this.name = "FeedReadError";
    }
}

export function feedHttpError(status: number) {
    const inaccessible = status === 401 || status === 403;
    return new FeedReadError(
        inaccessible
            ? "This page is not public. Use a page that does not require sign-in."
            : `This address returned HTTP ${status}.`,
        inaccessible ? "inaccessible" : "http",
        status,
    );
}

// Background refresh also records failures from the parser and the network layer.
export function feedReadError(
    error: unknown,
    httpStatus: number | null,
): FeedReadError {
    if (error instanceof FeedReadError) {
        return error;
    }
    let kind: FeedErrorKind = httpStatus === null ? "network" : "parse";
    if (
        error instanceof ApplicationApiError &&
        error.code === "unsupported_content"
    ) {
        kind = "unsupported_content";
    } else if (
        error instanceof DOMException &&
        (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
        kind = "timeout";
    }
    return new FeedReadError(
        error instanceof Error ? error.message : String(error),
        kind,
        httpStatus,
        { cause: error },
    );
}
