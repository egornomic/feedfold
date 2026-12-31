import type { AiProviderAdapter } from "../types.js";
import { Answer, refused, tokenCount, unfinished } from "./answer.js";
import { endpoint, postJson, record, records } from "./http.js";

const label = "OpenAI";

export function openaiProvider(
    base = "https://api.openai.com/v1",
): AiProviderAdapter {
    return {
        id: "openai",
        label,
        defaultModel: "gpt-5.6-luna",
        models: [{ id: "gpt-5.6-luna", label: "GPT-5.6 Luna" }],
        async generateText(request) {
            const response = await postJson(
                label,
                endpoint(base, "/responses"),
                { Authorization: `Bearer ${request.apiKey}` },
                {
                    model: request.model,
                    instructions: request.system,
                    input: request.input,
                    max_output_tokens: request.maxOutputTokens,
                    reasoning: {
                        effort: request.webSearch ? "low" : "none",
                    },
                    text: { verbosity: "low" },
                    store: false,
                    ...(request.webSearch
                        ? {
                              tools: [
                                  {
                                      type: "web_search",
                                      search_context_size: "medium",
                                  },
                              ],
                              tool_choice: "required",
                              max_tool_calls: 5,
                          }
                        : {}),
                },
                request.signal,
            );
            if (response.status !== "completed") {
                if (
                    record(response.incomplete_details)?.reason ===
                    "content_filter"
                ) {
                    refused(label);
                }
                unfinished(label);
            }

            const answer = new Answer();
            for (const item of records(response.output)) {
                for (const block of records(item.content)) {
                    if (block.type === "refusal") {
                        refused(label);
                    }
                    if (
                        block.type !== "output_text" ||
                        typeof block.text !== "string"
                    ) {
                        continue;
                    }
                    const offset = answer.append(block.text);
                    if (!request.webSearch) {
                        continue;
                    }
                    for (const annotation of records(block.annotations)) {
                        const { start_index: start, end_index: end } =
                            annotation;
                        if (
                            annotation.type !== "url_citation" ||
                            typeof start !== "number" ||
                            typeof end !== "number" ||
                            !Number.isInteger(start) ||
                            !Number.isInteger(end) ||
                            start < 0 ||
                            end <= start ||
                            end > block.text.length
                        ) {
                            continue;
                        }
                        const source = answer.source(
                            annotation.url,
                            annotation.title,
                        );
                        if (source !== null) {
                            answer.cite(offset + start, offset + end, [source]);
                        }
                    }
                }
            }
            const usage = record(response.usage);
            return answer.finish(label, {
                inputTokens: tokenCount(usage?.input_tokens),
                outputTokens: tokenCount(usage?.output_tokens),
            });
        },
    };
}
