import type { AiGrounding, AiProvider, AiUsage } from "../../../shared/ai.js";
import type { ApiInput } from "../../../shared/api/operations.js";

export type AiRequestCredential = ApiInput<"saveAiProviderKey">;

export interface AiCredentialCipher {
    encrypt(userId: number, provider: AiProvider, plaintext: string): string;
    decrypt(userId: number, provider: AiProvider, envelope: string): string;
}

export interface TextRequest {
    system: string;
    input: string;
    videoUrl?: string;
    maxOutputTokens: number;
    webSearch: boolean;
}

interface AiGenerationRequest extends TextRequest {
    apiKey: string;
    model: string;
    signal: AbortSignal;
}

export interface AiGenerationResult {
    text: string;
    usage: AiUsage;
    grounding: AiGrounding | null;
}

export interface AiProviderAdapter {
    id: AiProvider;
    defaultModel: string;
    generateText(request: AiGenerationRequest): Promise<AiGenerationResult>;
}
