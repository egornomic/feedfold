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
