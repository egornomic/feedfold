import manifest from "../../../package.json" with { type: "json" };
import { ApplicationApiError } from "../errors.js";

export async function readResponseText(
    response: Response,
    maxBytes: number,
    limitMessage: string,
): Promise<string> {
    if (Number(response.headers.get("content-length")) > maxBytes) {
        await response.body?.cancel();
        throw new ApplicationApiError(422, limitMessage, "unsupported_content");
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
                throw new ApplicationApiError(
                    422,
                    limitMessage,
                    "unsupported_content",
                );
            }
            chunks.push(value);
        }
        return new TextDecoder().decode(Buffer.concat(chunks, totalBytes));
    } finally {
        reader.releaseLock();
    }
}

export const USER_AGENT = `feedfold/${manifest.version} (+self-hosted feed reader)`;

export function readFeedResponse(response: Response): Promise<string> {
    return readResponseText(
        response,
        10 * 1024 * 1024,
        "The source is larger than the 10 MiB feed limit.",
    );
}
