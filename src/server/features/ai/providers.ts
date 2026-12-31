import type { AiProvider } from "../../../shared/types.js";
import { anthropicProvider } from "./providers/anthropic.js";
import { geminiProvider } from "./providers/gemini.js";
import { openaiProvider } from "./providers/openai.js";
import type { AiProviderAdapter } from "./types.js";

export function createAiProviders(
    endpoints: Partial<Record<AiProvider, string>> = {},
): ReadonlyMap<AiProvider, AiProviderAdapter> {
    const providers = [
        geminiProvider(endpoints.gemini),
        openaiProvider(endpoints.openai),
        anthropicProvider(endpoints.anthropic),
    ];
    return new Map(providers.map((provider) => [provider.id, provider]));
}
