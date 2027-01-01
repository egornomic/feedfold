export const AI_PROVIDER_LABELS = {
    gemini: "Google Gemini",
    openai: "OpenAI",
    anthropic: "Anthropic",
} as const;
export type AiProvider = keyof typeof AI_PROVIDER_LABELS;
export const AI_PROVIDER_IDS = Object.keys(AI_PROVIDER_LABELS) as AiProvider[];

export const YOUTUBE_SUMMARY_PROVIDER: AiProvider = "gemini";

export interface AiRequestCredential {
    provider: AiProvider;
    apiKey: string;
}
export type AiArticleSourceKind = "full" | "feed" | "excerpt";

interface AiProviderOption {
    id: AiProvider;
    label: string;
    configured: boolean;
    defaultModel: string;
}

export interface AiModelSelection {
    provider: AiProvider;
    model: string;
}

export interface AiSettings {
    credentialStorageAvailable: boolean;
    providers: AiProviderOption[];
    features: {
        articleSummary: AiModelSelection | null;
    };
}

export interface AiUsage {
    inputTokens: number | null;
    outputTokens: number | null;
}

export interface AiCustomPrompt {
    id: string;
    name: string;
    prompt: string;
}

interface AiGroundingSource {
    uri: string;
    title: string;
}

interface AiGroundingSupport {
    startIndex: number;
    endIndex: number;
    sourceIndices: number[];
}

export interface AiGrounding {
    sources: AiGroundingSource[];
    supports: AiGroundingSupport[];
    searchSuggestionsHtml: string | null;
}

export interface ArticleAiSummary {
    text: string;
    promptId: string | null;
    provider: AiProvider;
    model: string;
    sourceKind: AiArticleSourceKind;
    generatedAt: string;
    usage: AiUsage;
    grounding: AiGrounding | null;
}

export interface ArticleAiTranslation {
    html: string;
    language: string;
    provider: AiProvider;
    model: string;
    sourceKind: AiArticleSourceKind;
    generatedAt: string;
    usage: AiUsage;
}
