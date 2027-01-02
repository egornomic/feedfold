import type { AiArticleSourceKind, AiProvider } from "../../shared/ai.js";
import type {
    FeedInput,
    FeedUpdateInput,
    FolderInput,
    RuleInput,
    WebFeedSelectionInput,
} from "../../shared/api/inputs.js";
import type { ApiInput } from "../../shared/api/operations.js";
import type { ArticleStateInput } from "../../shared/api/reading-inputs.js";
import type { ImportResult } from "../../shared/opml.js";
import { accountApi } from "./account-api.js";
import { type ApiRuntime, readerApi } from "./api-contract.js";

export function createApiClient(runtime: ApiRuntime) {
    const { request } = runtime;
    return {
        ...accountApi(request),
        youtubeStatus: (signal: AbortSignal) =>
            request("youtubeStatus", undefined, { signal }),

        connectYouTube: (filterShorts: boolean) =>
            request("connectYouTube", { filterShorts }),

        disconnectYouTube: (removeFeeds: boolean) =>
            request("disconnectYouTube", { removeFeeds }),

        ...readerApi(request),
        startupAccountId: runtime.startupAccountId,
        startupReader: runtime.startupReader,
        forgetStartupAccount: runtime.forgetStartupAccount,
        subscribeReaderDataInvalidations:
            runtime.subscribeReaderDataInvalidations,

        telegramArticleMedia: (id: number, signal?: AbortSignal) =>
            request("telegramArticleMedia", { id }, { signal }),

        xArticleMedia: (id: number, postId: string, signal?: AbortSignal) =>
            request("xArticleMedia", { id, postId }, { signal }),

        loadFullContent: (id: number) => request("loadFullContent", { id }),

        summarizeArticle: (
            id: number,
            promptId: string | null,
            regenerate = false,
            provider?: AiProvider | null,
        ) =>
            request(
                "summarizeArticle",
                { id, promptId, regenerate },
                { aiProvider: provider },
            ),

        translateArticle: (
            id: number,
            sourceKind: AiArticleSourceKind,
            provider?: AiProvider | null,
        ) =>
            request(
                "translateArticle",
                { id, sourceKind },
                { aiProvider: provider },
            ),

        updateArticleState: (id: number, state: ArticleStateInput["state"]) =>
            request("updateArticleState", { id, state }),

        previewMarkRead: (body: ApiInput<"previewMarkRead">) =>
            request("previewMarkRead", body),

        markRead: (body: ApiInput<"markRead">) => request("markRead", body),

        refresh: (feedIds?: number[]) =>
            request("refresh", feedIds ? { feedIds } : {}),

        discoverFeed: (url: string) => request("discoverFeed", { url }),

        analyzeWebPage: (url: string) => request("analyzeWebPage", { url }),

        createFeed: (input: FeedInput) => request("createFeed", input),

        feed: (id: number) => request("feed", { id }),

        updateFeed: (id: number, input: FeedUpdateInput) =>
            request("updateFeed", { id, input }),

        deleteFeed: (id: number) => request("deleteFeed", { id }),

        analyzeWebFeed: (id: number) => request("analyzeWebFeed", { id }),

        updateWebFeedSelection: (id: number, input: WebFeedSelectionInput) =>
            request("updateWebFeedSelection", { id, input }),

        createFolder: (input: FolderInput) => request("createFolder", input),

        updateFolder: (id: number, input: Partial<FolderInput>) =>
            request("updateFolder", { id, input }),

        deleteFolder: (id: number) => request("deleteFolder", { id }),

        previewRule: (input: ApiInput<"previewRule">, signal?: AbortSignal) =>
            request("previewRule", input, { signal }),

        createRule: (input: ApiInput<"createRule">) =>
            request("createRule", input),

        updateRule: (id: number, input: Partial<RuleInput>) =>
            request("updateRule", { id, input }),

        deleteRule: (id: number) => request("deleteRule", { id }),

        updateSettings: (input: ApiInput<"updateSettings">) =>
            request("updateSettings", input),

        updateAiModel: (input: ApiInput<"updateAiModel">) =>
            request("updateAiModel", input),

        saveAiProviderKey: (provider: AiProvider, apiKey: string) =>
            request("saveAiProviderKey", { provider, apiKey }),

        deleteAiProviderKey: (provider: AiProvider) =>
            request("deleteAiProviderKey", { provider }),

        async importOpml(file: File): Promise<ImportResult> {
            const opml = await file.text();
            return request("importOpml", { opml });
        },

        exportOpml: runtime.exportOpml,
    };
}
