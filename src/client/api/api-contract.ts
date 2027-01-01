import type { AiProvider } from "../../shared/ai.js";
import type {
    ApiInput,
    ApiOperation,
    ApiOutput,
} from "../../shared/api/operations.js";

export interface ApiRequestOptions {
    signal?: AbortSignal | undefined;
    aiProvider?: AiProvider | null | undefined;
}

export type SendRequest = <K extends ApiOperation>(
    operation: K,
    payload: ApiInput<NoInfer<K>>,
    options?: ApiRequestOptions,
) => Promise<ApiOutput<K>>;

export const AUTH_REQUIRED_EVENT = "feedfold:auth-required";

export class ApiError extends Error {
    status: number;
    code: string | null;
    operationId: string | null;

    constructor(
        message: string,
        status: number,
        code: string | null = null,
        operationId: string | null = null,
    ) {
        super(message);
        this.name = "ApiError";
        this.status = status;
        this.code = code;
        this.operationId = operationId;
    }
}

export function errorMessage(error: unknown): string {
    return error instanceof Error
        ? error.message
        : "Something went wrong. Try again.";
}
