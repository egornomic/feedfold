import type { AiUsage } from "../../../../shared/types.js";
import type { AiProviderAdapter } from "../types.js";
import { Answer, refused, tokenCount, unfinished } from "./answer.js";
import { endpoint, postJson, record, records } from "./http.js";

const label = "Anthropic";

export function anthropicProvider(
    base = "https://api.anthropic.com/v1",
): AiProviderAdapter {
    return {
        id: "anthropic",
        label,
        defaultModel: "claude-haiku-4-5",
        models: [{ id: "claude-haiku-4-5", label: "Claude Haiku 4.5" }],
        async generateText(request) {
            const messages: Array<{
                role: "user" | "assistant";
                content: unknown;
            }> = [{ role: "user", content: request.input }];
            const usage: AiUsage = { inputTokens: null, outputTokens: null };
            let response: Record<string, unknown>;
            do {
                response = await postJson(
                    label,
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
                const counts = record(response.usage);
                const input = tokenCount(counts?.input_tokens);
                const output = tokenCount(counts?.output_tokens);
                if (input !== null) {
                    usage.inputTokens = (usage.inputTokens ?? 0) + input;
                }
                if (output !== null) {
                    usage.outputTokens = (usage.outputTokens ?? 0) + output;
                }
                if (response.stop_reason === "pause_turn") {
                    const pausedContent = Array.isArray(response.content)
                        ? response.content
                        : [];
                    messages.push({
                        role: "assistant",
                        content: pausedContent,
                    });
                }
            } while (response.stop_reason === "pause_turn");
            if (response.stop_reason === "refusal") {
                refused(label);
            }
            if (response.stop_reason !== "end_turn") {
                unfinished(label);
            }
            const answer = new Answer();
            for (const block of records(response.content)) {
                if (block.type !== "text" || typeof block.text !== "string") {
                    continue;
                }
                const offset = answer.append(block.text);
                if (!request.webSearch) {
                    continue;
                }
                const sources: number[] = [];
                for (const citation of records(block.citations)) {
                    if (citation.type === "web_search_result_location") {
                        const index = answer.source(
                            citation.url,
                            citation.title,
                        );
                        if (index !== null) {
                            sources.push(index);
                        }
                    }
                }
                answer.cite(offset, offset + block.text.length, sources);
            }
            return answer.finish(label, usage);
        },
    };
}
