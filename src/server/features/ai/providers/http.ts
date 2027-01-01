import { AI_PROVIDER_LABELS, type AiProvider } from "../../../../shared/ai.js";
import { AiError } from "../errors.js";

export function endpoint(base: string, path: string): string {
    return `${base.replace(/\/$/, "")}${path}`;
}

function providerError(
    provider: AiProvider,
    status: number,
    body: unknown,
): AiError {
    const details = record(record(body)?.error);
    if (
        status === 401 ||
        (provider === "gemini" &&
            status === 400 &&
            details?.status === "INVALID_ARGUMENT" &&
            typeof details.message === "string" &&
            details.message.includes("API key not valid"))
    ) {
        return new AiError(
            "AI_KEY_REJECTED",
            502,
            `${AI_PROVIDER_LABELS[provider]} rejected the saved API key. Update it in Settings.`,
        );
    }
    if (
        provider === "gemini" &&
        status === 400 &&
        details?.status === "FAILED_PRECONDITION" &&
        details.message === "User location is not supported for the API use."
    ) {
        return new AiError(
            "AI_REGION_UNSUPPORTED",
            422,
            "Google Gemini does not support the network location used by " +
                "feedfold. Check the network or VPN on the device running " +
                "feedfold, or choose another AI provider in Settings.",
        );
    }
    if (status === 429) {
        return new AiError(
            "AI_RATE_LIMITED",
            429,
            `${AI_PROVIDER_LABELS[provider]} is rate limiting requests. Try again shortly.`,
        );
    }
    if (status === 400 || status === 403 || status === 404 || status === 422) {
        return new AiError(
            "AI_MODEL_UNAVAILABLE",
            422,
            `The selected ${AI_PROVIDER_LABELS[provider]}` +
                " model could not process this article. Check the model ID in " +
                "Settings.",
        );
    }
    return new AiError(
        "AI_PROVIDER_FAILED",
        502,
        `${AI_PROVIDER_LABELS[provider]} could not complete this request. Try again.`,
    );
}

export async function postJson(
    provider: AiProvider,
    url: string,
    headers: Record<string, string>,
    body: unknown,
    signal: AbortSignal,
): Promise<Record<string, unknown>> {
    let response: Response;
    try {
        response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...headers },
            body: JSON.stringify(body),
            signal,
        });
    } catch (error) {
        if (
            error instanceof Error &&
            (error.name === "AbortError" || error.name === "TimeoutError")
        ) {
            throw new AiError(
                "AI_PROVIDER_TIMEOUT",
                504,
                `${AI_PROVIDER_LABELS[provider]} did not respond in time. Try again.`,
            );
        }
        throw new AiError(
            "AI_PROVIDER_FAILED",
            502,
            `${AI_PROVIDER_LABELS[provider]} could not be reached. Try again.`,
        );
    }
    if (!response.ok) {
        let body: unknown;
        try {
            body = await response.json();
        } catch {
            body = null;
        }
        throw providerError(provider, response.status, body);
    }
    try {
        const value = record(await response.json());
        if (!value) {
            throw new Error();
        }
        return value;
    } catch {
        throw new AiError(
            "AI_PROVIDER_FAILED",
            502,
            `${AI_PROVIDER_LABELS[provider]} returned an unreadable response. Try again.`,
        );
    }
}

export function record(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

export function records(value: unknown): Record<string, unknown>[] {
    return Array.isArray(value)
        ? value.map(record).filter((item) => item !== null)
        : [];
}
