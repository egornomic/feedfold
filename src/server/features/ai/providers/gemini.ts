import { AiError } from "../errors.js";
import type { AiProviderAdapter } from "../types.js";
import { Answer, refused, tokenCount, unfinished } from "./answer.js";
import { endpoint, postJson, record, records } from "./http.js";

function groundedSegmentRange(
    segment: Record<string, unknown>,
    text: string,
): { startIndex: number; endIndex: number } | null {
    if (
        typeof segment.startIndex !== "number" ||
        typeof segment.endIndex !== "number" ||
        !Number.isInteger(segment.startIndex) ||
        !Number.isInteger(segment.endIndex) ||
        segment.startIndex < 0 ||
        segment.endIndex <= segment.startIndex
    ) {
        return null;
    }
    let startIndex = segment.startIndex;
    let endIndex = segment.endIndex;
    if (
        typeof segment.text === "string" &&
        segment.text.length > 0 &&
        text.slice(startIndex, endIndex) !== segment.text
    ) {
        let nearestIndex = -1;
        for (
            let matchIndex = text.indexOf(segment.text);
            matchIndex >= 0;
            matchIndex = text.indexOf(segment.text, matchIndex + 1)
        ) {
            if (
                nearestIndex < 0 ||
                Math.abs(matchIndex - startIndex) <
                    Math.abs(nearestIndex - startIndex)
            ) {
                nearestIndex = matchIndex;
            }
        }
        if (nearestIndex >= 0) {
            startIndex = nearestIndex;
            endIndex = startIndex + segment.text.length;
        }
    }
    return endIndex <= text.length ? { startIndex, endIndex } : null;
}

function geminiGrounding(
    value: unknown,
    text: string,
    answer: Answer,
): string | null {
    const metadata = record(value);
    if (!metadata) {
        return null;
    }
    const queries = Array.isArray(metadata.webSearchQueries)
        ? metadata.webSearchQueries
        : [];
    const searchEntryPoint = record(metadata.searchEntryPoint);
    const searchSuggestionsHtml = searchEntryPoint?.renderedContent;
    if (queries.length === 0 && typeof searchSuggestionsHtml !== "string") {
        return null;
    }
    if (
        typeof searchSuggestionsHtml !== "string" ||
        !searchSuggestionsHtml.trim()
    ) {
        throw new AiError(
            "AI_PROVIDER_FAILED",
            502,
            "Google Gemini omitted the required Search Suggestions. Try again.",
        );
    }

    // Keep the original chunk positions so references survive rejected URLs.
    const chunks: unknown[] = Array.isArray(metadata.groundingChunks)
        ? metadata.groundingChunks
        : [];
    const sources = chunks.map((chunk) => {
        const web = record(record(chunk)?.web);
        return answer.source(web?.uri, web?.title);
    });
    for (const support of records(metadata.groundingSupports)) {
        const segment = record(support.segment);
        const range = segment && groundedSegmentRange(segment, text);
        if (!range || !Array.isArray(support.groundingChunkIndices)) {
            continue;
        }
        const indices = support.groundingChunkIndices
            .map((index) => (typeof index === "number" ? sources[index] : null))
            .filter((index) => index != null);
        answer.cite(range.startIndex, range.endIndex, indices);
    }
    return searchSuggestionsHtml;
}

const label = "Google Gemini";

export function geminiProvider(
    base = "https://generativelanguage.googleapis.com/v1beta",
): AiProviderAdapter {
    return {
        id: "gemini",
        label,
        defaultModel: "gemini-3.6-flash",
        models: [{ id: "gemini-3.6-flash", label: "Gemini 3.6 Flash" }],
        async generateText(request) {
            const requestParts: Array<Record<string, unknown>> = [];
            if (request.videoUrl) {
                requestParts.push({
                    fileData: {
                        fileUri: request.videoUrl,
                        mimeType: "video/*",
                    },
                });
            }
            requestParts.push({ text: request.input });
            const response = await postJson(
                label,
                endpoint(
                    base,
                    `/models/${encodeURIComponent(request.model)}:generateContent`,
                ),
                { "x-goog-api-key": request.apiKey },
                {
                    store: false,
                    systemInstruction: {
                        parts: [{ text: request.system }],
                    },
                    contents: [{ role: "user", parts: requestParts }],
                    generationConfig: {
                        // Gemini counts reasoning against the output budget, too.
                        maxOutputTokens: Math.max(
                            request.maxOutputTokens,
                            8_192,
                        ),
                        thinkingConfig: { thinkingLevel: "low" },
                    },
                    ...(request.webSearch
                        ? { tools: [{ google_search: {} }] }
                        : {}),
                },
                request.signal,
            );
            const first = records(response.candidates)[0];
            const reason = first?.finishReason;
            if (
                typeof record(response.promptFeedback)?.blockReason ===
                    "string" ||
                (typeof reason === "string" &&
                    [
                        "SAFETY",
                        "BLOCKLIST",
                        "PROHIBITED_CONTENT",
                        "IMAGE_SAFETY",
                    ].includes(reason))
            ) {
                refused(label);
            }
            if (!first || reason !== "STOP") {
                unfinished(label);
            }
            const text = records(record(first.content)?.parts)
                .map((part) => (typeof part.text === "string" ? part.text : ""))
                .join("");
            const answer = new Answer();
            answer.append(text);
            const suggestions = request.webSearch
                ? geminiGrounding(first.groundingMetadata, text, answer)
                : null;
            const usage = record(response.usageMetadata);
            return answer.finish(
                label,
                {
                    inputTokens: tokenCount(usage?.promptTokenCount),
                    outputTokens: tokenCount(usage?.candidatesTokenCount),
                },
                suggestions,
            );
        },
    };
}
