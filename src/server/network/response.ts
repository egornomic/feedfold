import { ApplicationApiError } from "../errors.js";

export function mediaType(value: string | null | undefined): string {
    return value?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

export function isHtmlType(type: string): boolean {
    return type === "text/html" || type === "application/xhtml+xml";
}

export class ResponseTooLarge extends ApplicationApiError {
    constructor(
        message: string,
        readonly publisherStatus: number,
    ) {
        super(422, message, "unsupported_content");
    }
}

export async function readResponseText(
    response: Response,
    maxBytes: number,
    limitMessage: string,
): Promise<string> {
    if (Number(response.headers.get("content-length")) > maxBytes) {
        await response.body?.cancel();
        throw new ResponseTooLarge(limitMessage, response.status);
    }
    if (!response.body) {
        return "";
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
                await reader.cancel();
                throw new ResponseTooLarge(limitMessage, response.status);
            }
            chunks.push(value);
        }
        return new TextDecoder().decode(Buffer.concat(chunks, totalBytes));
    } finally {
        reader.releaseLock();
    }
}
