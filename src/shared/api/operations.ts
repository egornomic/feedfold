import type {
    AuthenticationResponseJSON,
    PublicKeyCredentialCreationOptionsJSON,
    PublicKeyCredentialRequestOptionsJSON,
    RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import type { z } from "zod";
import type {
    AiSettings,
    ArticleAiSummary,
    ArticleAiTranslation,
} from "../ai.js";
import type { Rule, RulePreview } from "../rules.js";
import type {
    AppSettings,
    Article,
    ArticlePage,
    BootstrapData,
    Feed,
    FeedDiscoveryResult,
    Folder,
    ImportResult,
    InvitationOverview,
    RefreshResult,
    RegistrationMode,
    SessionUser,
    TelegramArticleMedia,
    WebFeedAnalysis,
    XArticleMedia,
    YouTubeStatus,
} from "../types.js";
import type { authInputs } from "./auth-inputs.js";
import type { inputs } from "./inputs.js";

interface AuthConfig {
    registrationMode: RegistrationMode;
    registrationAvailable: boolean;
    passkeysAvailable: boolean;
}

export interface PasskeySummary {
    id: string;
    name: string;
    createdAt: string;
    lastUsedAt: string | null;
    deviceType: string;
    backedUp: boolean;
}

type Input<K extends keyof typeof inputs> = z.input<(typeof inputs)[K]>;
type AuthInput<K extends keyof typeof authInputs> = z.input<
    (typeof authInputs)[K]
>;
type ResourceId = { id: number };
type Operation<Payload, Result> = { input: Payload; output: Result };

type SessionResponse = { user: SessionUser; readerVersion?: string };

interface ApiOperations {
    session: Operation<undefined, SessionResponse>;
    login: Operation<AuthInput<"loginCredentials">, SessionResponse>;
    register: Operation<AuthInput<"registrationCredentials">, SessionResponse>;
    passkeySignupOptions: Operation<
        AuthInput<"passkeySignup">,
        {
            registrationId: string;
            options: PublicKeyCredentialCreationOptionsJSON;
        }
    >;
    completePasskeySignup: Operation<
        { registrationId: string; response: RegistrationResponseJSON },
        SessionResponse
    >;
    logout: Operation<undefined, void>;
    authConfig: Operation<undefined, AuthConfig>;
    invitations: Operation<undefined, InvitationOverview>;
    createInvitation: Operation<
        AuthInput<"createInvitation">,
        { id: string; number: number; code: string }
    >;
    revokeInvitation: Operation<AuthInput<"invitation">, void>;
    changePassword: Operation<AuthInput<"passwordCredential">, void>;
    removePassword: Operation<undefined, void>;
    deleteAccount: Operation<undefined, void>;
    stepUpPassword: Operation<AuthInput<"stepUpPassword">, void>;
    stepUpPasskeyOptions: Operation<
        AuthInput<"stepUpOptions">,
        {
            ceremonyId: string;
            options: PublicKeyCredentialRequestOptionsJSON;
        }
    >;
    stepUpPasskey: Operation<
        { ceremonyId: string; response: AuthenticationResponseJSON },
        void
    >;
    passkeys: Operation<
        undefined,
        { passkeys: PasskeySummary[]; hasPassword: boolean }
    >;
    passkeyRegistrationOptions: Operation<
        undefined,
        {
            ceremonyId: string;
            options: PublicKeyCredentialCreationOptionsJSON;
        }
    >;
    registerPasskey: Operation<
        { ceremonyId: string; response: RegistrationResponseJSON },
        { passkey: PasskeySummary }
    >;
    renamePasskey: Operation<
        AuthInput<"passkey"> & AuthInput<"passkeyRename">,
        { passkey: PasskeySummary }
    >;
    deletePasskey: Operation<AuthInput<"passkey">, void>;
    passkeyAuthenticationOptions: Operation<
        undefined,
        {
            ceremonyId: string;
            options: PublicKeyCredentialRequestOptionsJSON;
        }
    >;
    passkeyLogin: Operation<
        { ceremonyId: string; response: AuthenticationResponseJSON },
        SessionResponse
    >;
    youtubeStatus: Operation<undefined, YouTubeStatus>;
    connectYouTube: Operation<Input<"connectYouTube">, { url: string }>;
    disconnectYouTube: Operation<Input<"disconnectYouTube">, void>;
    bootstrap: Operation<undefined, BootstrapData>;
    articles: Operation<Input<"articles">, ArticlePage>;
    article: Operation<ResourceId, Article>;
    telegramArticleMedia: Operation<ResourceId, TelegramArticleMedia>;
    xArticleMedia: Operation<ResourceId & { postId: string }, XArticleMedia>;
    loadFullContent: Operation<ResourceId, Article>;
    summarizeArticle: Operation<
        ResourceId & Input<"summarizeArticle">,
        ArticleAiSummary
    >;
    translateArticle: Operation<
        ResourceId & Input<"translateArticle">,
        ArticleAiTranslation
    >;
    updateArticleState: Operation<
        ResourceId & { state: Input<"updateArticleState"> },
        Article
    >;
    previewMarkRead: Operation<
        Input<"previewMarkRead">,
        { count: number; olderThan: string }
    >;
    markRead: Operation<Input<"markRead">, { updated: number }>;
    refresh: Operation<Input<"refresh">, RefreshResult>;
    discoverFeed: Operation<Input<"url">, FeedDiscoveryResult>;
    analyzeWebPage: Operation<Input<"url">, WebFeedAnalysis>;
    createFeed: Operation<Input<"createFeed">, Feed>;
    feed: Operation<ResourceId, Feed>;
    updateFeed: Operation<ResourceId & { input: Input<"updateFeed"> }, Feed>;
    deleteFeed: Operation<ResourceId, void>;
    analyzeWebFeed: Operation<ResourceId, WebFeedAnalysis>;
    updateWebFeedSelection: Operation<
        ResourceId & { input: Input<"updateWebFeedSelection"> },
        Feed
    >;
    createFolder: Operation<Input<"createFolder">, Folder>;
    updateFolder: Operation<
        ResourceId & { input: Input<"updateFolder"> },
        Folder
    >;
    deleteFolder: Operation<ResourceId, void>;
    rules: Operation<undefined, { rules: Rule[] }>;
    previewRule: Operation<Input<"previewRule">, RulePreview>;
    createRule: Operation<Input<"createRule">, Rule>;
    updateRule: Operation<ResourceId & { input: Input<"updateRule"> }, Rule>;
    deleteRule: Operation<ResourceId, void>;
    updateSettings: Operation<Input<"updateSettings">, AppSettings>;
    updateAiModel: Operation<Input<"updateAiModel">, AiSettings>;
    saveAiProviderKey: Operation<
        Input<"saveAiProviderKey"> & { provider: Input<"aiProvider"> },
        AiSettings
    >;
    deleteAiProviderKey: Operation<
        { provider: Input<"aiProvider"> },
        AiSettings
    >;
    importOpml: Operation<Input<"importOpml">, ImportResult>;
    exportOpml: Operation<undefined, string>;
}

export type ApiOperation = keyof ApiOperations;
export type ApiInput<K extends ApiOperation> = ApiOperations[K]["input"];
export type ApiOutput<K extends ApiOperation> = ApiOperations[K]["output"];

export type ApiRequest<K extends ApiOperation = ApiOperation> = {
    [P in K]: { operation: P } & (undefined extends ApiInput<P>
        ? { payload?: ApiInput<P> }
        : { payload: ApiInput<P> });
}[K];
