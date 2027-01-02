import type { AiUsage } from "../../../../shared/ai.js";
import type { AiProviderAdapter } from "../types.js";
import { Answer, refused, tokenUsage, unfinished } from "./answer.js";
import { endpoint, postJson, record, records } from "./http.js";

const id = "anthropic";

export function anthropicProvider(
    base = "https://api.anthropic.com/v1",
): AiProviderAdapter {
    return {
        id,
        defaultModel: "claude-haiku-4-5",
        async generateText(request) {
            const messages: Array<{
                role: "user" | "assistant";
                content: unknown;
            }> = [{ role: "user", content: request.input }];
            let usage: AiUsage | undefined;
            while (true) {
                const response = await postJson(
                    id,
                    endpoint(base, "/messages"),
                    {
                        "x-api-key": request.apiKey,
                        "anthropic-version": "2023-06-01",
                    },
                    {
                        model: request.model,
                        max_tokens: request.maxOutputTokens,
                        system: request.system,
                        messages,
                        ...(request.webSearch
                            ? {
                                  tools: [
                                      {
                                          type: "web_search_20250305",
                                          name: "web_search",
                                          max_uses: 5,
                                      },
                                  ],
                              }
                            : {}),
                    },
                    request.signal,
                );
                usage = tokenUsage(record(response.usage), usage);
                switch (response.stop_reason) {
                    case "pause_turn":
                        messages.push({
                            role: "assistant",
                            content: Array.isArray(response.content)
                                ? response.content
                                : [],
                        });
                        continue;
                    case "end_turn":
                        return readAnswer(
                            response.content,
                            usage,
                            !!request.webSearch,
                        );
                    case "refusal":
                        return refused(id);
                    default:
                        return unfinished(id);
                }
            }
        },
    };
}

function readAnswer(content: unknown, usage: AiUsage, search: boolean) {
    const answer = new Answer();
    for (const block of records(content)) {
        if (block.type !== "text" || typeof block.text !== "string") {
            continue;
        }
        const offset = answer.append(block.text);
        if (search) {
            const sources = records(block.citations)
                .filter(
                    (citation) =>
                        citation.type === "web_search_result_location",
                )
                .map((citation) => answer.source(citation.url, citation.title))
                .filter((index) => index !== null);
            answer.cite(offset, offset + block.text.length, sources);
        }
    }
    return answer.finish(id, usage);
}
