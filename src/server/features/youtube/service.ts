import { randomBytes } from "node:crypto";
import type Sqlite from "better-sqlite3";
import { youtubeChannelFeedUrl } from "../../../shared/youtube.js";
import {
    YOUTUBE_SYNC_UNAVAILABLE,
    type YouTubeConnectionResult,
    type YouTubeSyncStatus,
} from "../../../shared/youtube-sync.js";
import { WorkerPool } from "../../background/workers.js";
import { scheduleWrite } from "../../background/writes.js";
import { ApplicationApiError } from "../../errors.js";
import type { QuotaService } from "../../quota.js";
import type { ReaderChanges } from "../../reader-changes.js";
import type { RequestLimits } from "../../request-limits.js";
import { writeTransaction } from "../../sqlite.js";
import type { FeedService } from "../feeds/service.js";
import type { FolderRepository } from "../folders/repository.js";
import type { RuleRepository } from "../rules/repository.js";
import type { YouTubeConfig } from "./config.js";
import { digest, YouTubeTokenCipher } from "./crypto.js";
import {
    authorizationResponse,
    type YouTubeChannel,
    YouTubeGoogleClient,
} from "./google.js";
import { YouTubeRepository } from "./repository.js";

interface DueSync {
    userId: number;
    connection: string;
}

export class YouTubeService {
    private readonly repository: YouTubeRepository;
    private readonly google: YouTubeGoogleClient;
    private readonly cipher: YouTubeTokenCipher;
    private readonly active = new Map<number, Promise<void>>();
    private readonly revocations = new Set<Promise<void>>();
    private readonly syncs: WorkerPool<DueSync>;
    private due: number[] = [];
    private stopPolling?: () => void;

    constructor(
        private readonly database: {
            connection: Sqlite.Database;
            requestLimits: RequestLimits;
            quotas: QuotaService;
            folders: FolderRepository;
            rules: RuleRepository;
            feeds: FeedService;
        },
        private readonly readers: ReaderChanges,
        config: YouTubeConfig,
    ) {
        const { encryptionKey, ...google } = config;
        this.cipher = new YouTubeTokenCipher(encryptionKey);
        this.repository = new YouTubeRepository(
            database.connection,
            this.cipher,
        );
        this.google = new YouTubeGoogleClient(google, database.quotas);
        this.syncs = new WorkerPool(
            database.connection,
            1,
            () => this.claimNext(),
            async ({ userId, connection }) => {
                try {
                    await this.exclusive(userId, () =>
                        this.performSync(userId, connection),
                    );
                } catch {
                    // The connection records the failure and the next retry.
                }
            },
        );
    }

    status(userId: number): YouTubeSyncStatus {
        const status = this.repository.status(userId);
        return status
            ? { available: true, connected: true, ...status }
            : { ...YOUTUBE_SYNC_UNAVAILABLE, available: true };
    }

    beginAuthorization(
        userId: number,
        sessionToken: string,
        filterShorts: boolean,
    ): { url: string } | { retryAfter: number } {
        const retryAfter = this.database.requestLimits.consume(
            digest(`youtube-connect:${userId}`),
            { attempts: 5, windowMs: 10 * 60_000 },
        );
        if (retryAfter !== null) {
            return { retryAfter };
        }
        const state = randomBytes(32).toString("base64url");
        const verifier = randomBytes(32).toString("base64url");
        this.repository.storeState(
            userId,
            sessionToken,
            state,
            verifier,
            filterShorts,
        );
        return { url: this.google.authorizationUrl(state, digest(verifier)) };
    }

    private async exclusive(
        userId: number,
        action: () => Promise<void>,
    ): Promise<void> {
        if (this.syncs.stopped) {
            throw new ApplicationApiError(
                503,
                "The server is restarting. Try again shortly.",
            );
        }
        if (this.active.has(userId)) {
            throw new ApplicationApiError(
                409,
                "YouTube is syncing. Wait for it to finish and try again.",
            );
        }
        const promise = action();
        this.active.set(userId, promise);
        try {
            await promise;
        } finally {
            this.active.delete(userId);
        }
    }

    async completeAuthorization(
        userId: number,
        sessionToken: string,
        response: unknown,
    ): Promise<YouTubeConnectionResult> {
        const { state, code, error } = authorizationResponse.parse(response);
        const attempt = this.repository.consumeState(
            userId,
            sessionToken,
            state,
        );
        if (!attempt) {
            return "failed";
        }
        if (error) {
            return "cancelled";
        }
        if (!code) {
            return "failed";
        }
        await this.exclusive(userId, async () => {
            const previous = this.repository.encryptedRefreshToken(userId);
            const tokens = await this.google.exchange(code, attempt.verifier);
            const channel = await this.google.channel(tokens.accessToken);
            const connection = writeTransaction(
                this.database.connection,
                () => {
                    this.repository.requireCurrent(userId, previous);
                    const encrypted = this.repository.saveConnection(
                        userId,
                        channel,
                        tokens.refreshToken,
                    );
                    if (attempt.filterShorts) {
                        this.createShortsRule(userId);
                    }
                    return encrypted;
                },
            );
            await this.performSync(userId, connection, tokens.accessToken);
        });
        return "connected";
    }

    private youtubeFolderId(userId: number): number {
        return (
            this.database.folders.findRootFolderId(userId, "YouTube") ??
            this.database.folders.createFolder(userId, { name: "YouTube" }).id
        );
    }

    createShortsRule(userId: number): void {
        writeTransaction(this.database.connection, () => {
            this.database.rules.ensureShortsRule(
                userId,
                this.youtubeFolderId(userId),
            );
        });
    }

    // Called only with the complete, validated subscription snapshot. All feed
    // changes commit together.
    reconcile(
        userId: number,
        channels: YouTubeChannel[],
        connection = this.repository.encryptedRefreshToken(userId),
    ): void {
        writeTransaction(this.database.connection, () => {
            this.repository.requireCurrent(userId, connection);
            const pending = new Map(
                channels.map((channel) => [channel.id, channel]),
            );
            const managed = this.repository.managedFeeds(userId);
            for (const { channelId, feedId } of managed) {
                if (!pending.delete(channelId)) {
                    this.database.feeds.deleteFeed(userId, feedId);
                }
            }

            const added = this.subscribe(userId, pending);
            this.repository.finishSync(userId, added);
        });
        this.readers.publish(userId);
    }

    private subscribe(userId: number, pending: Map<string, YouTubeChannel>) {
        // Only new channels need matching. Never replace a managed feed
        // with a different spelling of the same URL and lose its history.
        const added = new Map<string, number>();
        if (!pending.size) {
            return added;
        }
        const existing = this.database.feeds.publishedFeedIds(userId);
        const missing = [];
        for (const channel of pending.values()) {
            const feedUrl = youtubeChannelFeedUrl(channel.id);
            const feedId = existing.get(feedUrl);
            if (feedId === undefined) {
                missing.push({ channel, feedUrl });
            } else {
                added.set(channel.id, feedId);
            }
        }
        const limit = this.database.feeds.exceededFeedLimit(
            userId,
            missing.length,
        );
        if (limit !== null) {
            throw new ApplicationApiError(
                409,
                `Your YouTube subscriptions would exceed the ${limit}` +
                    "-feed account limit. Remove some subscriptions " +
                    "before the next automatic sync. Your feeds have not " +
                    "changed.",
            );
        }
        const folderId =
            missing.length > 0 ? this.youtubeFolderId(userId) : null;
        for (const { channel, feedUrl } of missing) {
            const feedId = this.database.feeds.importFeed(userId, {
                importedFrom: "youtube",
                feedUrl,
                title: channel.title,
                siteUrl: `https://www.youtube.com/channel/${channel.id}`,
                folderId,
            });
            added.set(channel.id, feedId);
        }
        return added;
    }

    private async performSync(
        userId: number,
        connection: string,
        accessToken?: string,
    ): Promise<void> {
        try {
            const token =
                accessToken ??
                (await this.google.refresh(
                    this.cipher.decrypt(userId, connection),
                ));
            const channels = await this.google.subscriptions(token);
            await this.syncs.save(() =>
                this.reconcile(userId, channels, connection),
            );
        } catch (error) {
            const message =
                error instanceof ApplicationApiError
                    ? error.message
                    : "YouTube sync could not finish. Your feeds have not " +
                      "changed. Try again later.";
            await this.syncs.save(() =>
                this.repository.syncFailed(userId, connection, message),
            );
            throw new ApplicationApiError(
                error instanceof ApplicationApiError ? error.status : 502,
                message,
            );
        }
    }

    private removeConnection(
        userId: number,
        removeFeeds: boolean,
        connection: string | undefined,
    ): void {
        writeTransaction(this.database.connection, () => {
            this.repository.requireCurrent(userId, connection);
            if (removeFeeds) {
                for (const { feedId } of this.repository.managedFeeds(userId)) {
                    this.database.feeds.deleteFeed(userId, feedId);
                }
                this.database.rules.deleteYouTubeRules(userId);
            }
            this.repository.removeConnection(userId);
        });
        this.readers.publish(userId);
    }

    private async revoke(userId: number, encrypted: string) {
        return this.google.revoke(this.cipher.decrypt(userId, encrypted));
    }

    // Account deletion removes the connection by cascade. Keep only the
    // encrypted token until the transaction has committed.
    prepareRevocation(userId: number, onFailure: () => void) {
        const encrypted = this.repository.encryptedRefreshToken(userId);
        if (encrypted === undefined) {
            return;
        }
        // A slow provider must not delay clearing the browser session. Keep
        // the request until it finishes, including during server shutdown.
        return () => {
            const pending = this.revoke(userId, encrypted)
                .catch(onFailure)
                .finally(() => this.revocations.delete(pending));
            this.revocations.add(pending);
        };
    }

    async disconnect(userId: number, removeFeeds: boolean): Promise<void> {
        await this.exclusive(userId, async () => {
            const connection = this.repository.encryptedRefreshToken(userId);
            if (connection !== undefined) {
                await this.revoke(userId, connection);
            }
            this.removeConnection(userId, removeFeeds, connection);
        });
    }

    private claimNext(): DueSync | undefined {
        while (this.due[0] !== undefined) {
            const userId = this.due[0];
            const connection = this.active.has(userId)
                ? undefined
                : this.repository.claimDueSync(userId);
            // Keep the account queued if the write was blocked.
            this.due.shift();
            if (connection !== undefined) {
                return { userId, connection };
            }
        }
        return undefined;
    }

    start(): void {
        if (this.stopPolling || this.syncs.stopped) {
            return;
        }
        this.stopPolling = scheduleWrite(
            this.database.connection,
            60_000,
            () => {
                this.repository.expireStates();
                this.due = this.repository.dueAccounts();
                this.syncs.start();
            },
            "now",
        );
    }

    async stop(): Promise<void> {
        this.stopPolling?.();
        await Promise.allSettled([
            this.syncs.stop(),
            ...this.active.values(),
            ...this.revocations,
        ]);
    }
}
