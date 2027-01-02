import type { AiProviderAdapter } from "../types.js";
import { Answer, refused, tokenUsage, unfinished } from "./answer.js";
import { endpoint, postJson, record, records } from "./http.js";

const id = "openai";

export function openaiProvider(
    base = "https://api.openai.com/v1",
): AiProviderAdapter {
    return {
        id,
        defaultModel: "gpt-5.6-luna",
        async generateText(request) {
            const response = await postJson(
                id,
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
            return readAnswer(response, !!request.webSearch);
        },
    };
}

function readAnswer(response: Record<string, unknown>, search: boolean) {
    if (response.status !== "completed") {
        if (record(response.incomplete_details)?.reason === "content_filter") {
            refused(id);
        }
        unfinished(id);
    }

    const answer = new Answer();
    const blocks = records(response.output).flatMap((item) =>
        records(item.content),
    );
    for (const block of blocks) {
        if (block.type === "refusal") {
            refused(id);
        }
        if (block.type !== "output_text" || typeof block.text !== "string") {
            continue;
        }
        const offset = answer.append(block.text);
        if (search) {
            citeAnnotations(
                answer,
                block.annotations,
                offset,
                block.text.length,
            );
        }
    }
    return answer.finish(id, tokenUsage(record(response.usage)));
}

function citeAnnotations(
    answer: Answer,
    annotations: unknown,
    offset: number,
    length: number,
) {
    for (const annotation of records(annotations)) {
        const { start_index: start, end_index: end } = annotation;
        if (
            annotation.type !== "url_citation" ||
            typeof start !== "number" ||
            typeof end !== "number" ||
            !Number.isInteger(start) ||
            !Number.isInteger(end) ||
            start < 0 ||
            end <= start ||
            end > length
        ) {
            continue;
        }
        const source = answer.source(annotation.url, annotation.title);
        if (source !== null) {
            answer.cite(offset + start, offset + end, [source]);
        }
    }
}
