export class ApplicationApiError extends Error {
    constructor(
        readonly status: number,
        message: string,
        readonly code: string | null = null,
    ) {
        super(message);
        this.name = "ApplicationApiError";
    }
}

export function requireResource<T>(
    value: T | null | undefined,
    resource: string,
): T {
    if (value === null || value === undefined) {
        throw new ApplicationApiError(404, `${resource} was not found.`);
    }
    return value;
}

export class SessionRequiredError extends ApplicationApiError {
    constructor(message = "Sign in to continue.") {
        super(401, message, "SESSION_REQUIRED");
    }
}

export class InvalidRequestError extends ApplicationApiError {
    constructor(message: string) {
        super(400, message);
        this.name = "InvalidRequestError";
    }
}

export class OperationForbiddenError extends ApplicationApiError {
    constructor(message: string) {
        super(403, message);
        this.name = "OperationForbiddenError";
    }
}
