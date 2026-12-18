import manifest from "../../package.json" with { type: "json" };
import { readResponseText } from "./http-response.js";
import { fetchPublic } from "./public-network.js";

export const USER_AGENT = `feedfold/${manifest.version} (+self-hosted feed reader)`;

export function fetchFeed(
    value: string,
    options: RequestInit,
): Promise<Response> {
    return fetchPublic(value, options);
}

export function readFeedResponse(response: Response): Promise<string> {
    return readResponseText(
        response,
        10 * 1024 * 1024,
        "The source is larger than the 10 MiB feed limit.",
    );
}
