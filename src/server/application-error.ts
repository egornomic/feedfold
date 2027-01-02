import { SqliteError } from "better-sqlite3";
import { ZodError } from "zod";
import { SnapshotExpired } from "../shared/reading/pages.js";
import { ApplicationApiError } from "./errors.js";
import { FeedReadError } from "./features/feeds/error.js";
import { quotaMessage } from "./quota.js";

interface ApplicationErrorResponse {
    status: number;
    message: string;
    code: string | null;
}

/** Returns only errors that are safe to present to the reader. */
export function applicationError(
    error: unknown,
): ApplicationErrorResponse | null {
    if (error instanceof SnapshotExpired) {
        return { status: 410, message: error.message, code: error.code };
    }
    if (error instanceof ApplicationApiError) {
        return {
            status: error.status,
            message: error.message,
            code: error.code,
        };
    }
    if (error instanceof FeedReadError) {
        return { status: 422, message: error.message, code: error.kind };
    }
    if (error instanceof ZodError) {
        return {
            status: 400,
            message: error.issues[0]?.message ?? "The request is invalid.",
            code: null,
        };
    }
    if (error instanceof SqliteError) {
        if (error.code === "SQLITE_BUSY") {
            return {
                status: 503,
                message:
                    "The library is busy. Wait a few seconds and try again.",
                code: null,
            };
        }
        const storageError = quotaMessage(error);
        if (storageError) {
            return {
                status: 507,
                message: storageError,
                code: "quota_exceeded",
            };
        }
        if (
            error.code === "SQLITE_CONSTRAINT_UNIQUE" ||
            error.code === "SQLITE_CONSTRAINT_PRIMARYKEY"
        ) {
            return {
                status: 409,
                message: "This item already exists.",
                code: null,
            };
        }
        if (error.code === "SQLITE_CONSTRAINT_FOREIGNKEY") {
            return {
                status: 400,
                message:
                    "That feed or folder no longer exists. Reload and try again.",
                code: null,
            };
        }
    }
    return null;
}
