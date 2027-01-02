import type { AiProvider } from "../../shared/ai.js";
import type {
    ApiInput,
    ApiOperation,
    ApiOutput,
} from "../../shared/api/operations.js";
import type {
    ArticlePageRequest,
    ArticleStateInput,
} from "../../shared/api/reading-inputs.js";
import type { SessionUser } from "../../shared/auth.js";
import type { Rule } from "../../shared/rules.js";

export interface ApiRequestOptions {
    signal?: AbortSignal | undefined;
    aiProvider?: AiProvider | null | undefined;
}

export type SendRequest = <K extends ApiOperation>(
    operation: K,
    payload: ApiInput<NoInfer<K>>,
    options?: ApiRequestOptions,
) => Promise<ApiOutput<K>>;

export const AUTH_REQUIRED_EVENT = "feedfold:auth-required";

export type ReaderDataInvalidation = "connected" | "change" | ArticleStateInput;

export interface ApiRuntime {
    request: SendRequest;
    startupAccountId: () => string | null;
    forgetStartupAccount?: () => void;
    startupReader?: (session: Promise<SessionUser>) => {
        accountId: string;
        reader: ReturnType<typeof readerApi>;
    } | null;
    subscribeReaderDataInvalidations(
        listener: (reason: ReaderDataInvalidation) => void,
    ): () => void;
    exportOpml(): Promise<void>;
}

export function readerApi(request: SendRequest) {
    return {
        bootstrap: (signal?: AbortSignal) =>
            request("bootstrap", undefined, { signal }),

        articles: (query: ArticlePageRequest, signal?: AbortSignal) =>
            request("articles", query, { signal }),

        article: (id: number, signal?: AbortSignal) =>
            request("article", { id }, { signal }),

        async rules(signal?: AbortSignal): Promise<Rule[]> {
            const body = await request("rules", undefined, {
                signal,
            });
            return body.rules;
        },
    };
}
