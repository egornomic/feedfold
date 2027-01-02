import type { RegistrationMode } from "../shared/auth.js";

export const SESSION_SECONDS = 60 * 60 * 24 * 30;
export const SESSION_IDLE_DAYS = 7;

export interface ResourceQuotas {
    feedDiscoveriesPerDay: number | null;
    webAnalysesPerDay: number | null;
    chromiumConcurrent: number | null;
    articleExtractionsPerDay: number | null;
    articleExtractionsConcurrent: number | null;
    mediaProxyRequestsPerDay: number | null;
    opmlUploadBytes: number | null;
    opmlFeedsPerImport: number | null;
    articlesPerAccount: number | null;
    storedBytesPerAccount: number | null;
    outboundRequestsConcurrent: number | null;
    outboundRequestsPerDay: number | null;
    registeredAccounts: number | null;
    globalStoredBytes: number | null;
}

export interface ServicePolicy {
    manualRefresh: boolean;
    accountActivityWindowDays: number | null;
    maxFeedsPerAccount: number | null;
    maxWebFeedsPerAccount: number | null;
    maxPendingRefreshes: number | null;
    quotas: ResourceQuotas;
}

const UNLIMITED_QUOTAS: ResourceQuotas = {
    feedDiscoveriesPerDay: null,
    webAnalysesPerDay: null,
    chromiumConcurrent: null,
    articleExtractionsPerDay: null,
    articleExtractionsConcurrent: null,
    mediaProxyRequestsPerDay: null,
    opmlUploadBytes: null,
    opmlFeedsPerImport: null,
    articlesPerAccount: null,
    storedBytesPerAccount: null,
    outboundRequestsConcurrent: null,
    outboundRequestsPerDay: null,
    registeredAccounts: null,
    globalStoredBytes: null,
};

const DEFAULT_RESOURCE_QUOTAS: ResourceQuotas = {
    feedDiscoveriesPerDay: 100,
    webAnalysesPerDay: 5,
    chromiumConcurrent: 1,
    articleExtractionsPerDay: 100,
    articleExtractionsConcurrent: 2,
    mediaProxyRequestsPerDay: 1_000,
    opmlUploadBytes: 1_048_576,
    opmlFeedsPerImport: 300,
    articlesPerAccount: 20_000,
    storedBytesPerAccount: 128 * 1024 * 1024,
    outboundRequestsConcurrent: 10,
    outboundRequestsPerDay: 50_000,
    registeredAccounts: null,
    globalStoredBytes: 5 * 1024 * 1024 * 1024,
};

export const DESKTOP_POLICY: ServicePolicy = {
    manualRefresh: true,
    accountActivityWindowDays: null,
    maxFeedsPerAccount: null,
    maxWebFeedsPerAccount: null,
    maxPendingRefreshes: null,
    quotas: UNLIMITED_QUOTAS,
};

export const DEFAULT_SERVER_POLICY: ServicePolicy = {
    manualRefresh: false,
    accountActivityWindowDays: 7,
    maxFeedsPerAccount: 300,
    maxWebFeedsPerAccount: 3,
    maxPendingRefreshes: 2_000,
    quotas: DEFAULT_RESOURCE_QUOTAS,
};

export function serverPolicy(quotas: Partial<ResourceQuotas>): ServicePolicy {
    return {
        ...DEFAULT_SERVER_POLICY,
        quotas: { ...DEFAULT_SERVER_POLICY.quotas, ...quotas },
    };
}

export function registrationAccountCap(value: string | undefined): number {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export function registrationMode(value?: string): RegistrationMode {
    if (
        value !== undefined &&
        value !== "closed" &&
        value !== "invite" &&
        value !== "open"
    ) {
        throw new Error(
            "FEEDFOLD_REGISTRATION_MODE must be closed, invite, or open",
        );
    }
    return value ?? "closed";
}
