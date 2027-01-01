import { randomBytes } from "node:crypto";
import {
    hideShortsRule,
    isShortsRule,
    UNAVAILABLE_YOUTUBE,
    type YouTubeStatus,
    youtubeChannelFeedUrl,
} from "../../../shared/youtube.js";
import type { AppDatabase } from "../../database.js";
import { ApplicationApiError } from "../../errors.js";
import type { ReaderChanges } from "../../reader-changes.js";
import type { YouTubeConfig } from "./config.js";
import { digest, YouTubeTokenCipher } from "./crypto.js";
import { type YouTubeChannel, YouTubeGoogleClient } from "./google.js";

import { YouTubeRepository } from "./repository.js";

export class YouTubeService {
    private readonly repository: YouTubeRepository;
    private readonly google: YouTubeGoogleClient;
    private readonly cipher: YouTubeTokenCipher;
    private readonly active = new Map<number, Promise<unknown>>();
    private timer: NodeJS.Timeout | undefined;
    private sweep: Promise<void> | undefined;
    private stopped = false;

    constructor(
        private readonly database: Pick<
            AppDatabase,
            | "connection"
            | "requestLimits"
            | "quotas"
            | "folders"
            | "rules"
            | "feeds"
        >,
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
    }

    status(userId: number): YouTubeStatus {
        const status = this.repository.status(userId);
        return status
            ? { available: true, connected: true, ...status }
            : { ...UNAVAILABLE_YOUTUBE, available: true };
    }

    authorize(
        userId: number,
        sessionToken: string,
        filterShorts = false,
    ): string {
        const state = randomBytes(32).toString("base64url");
        const verifier = randomBytes(32).toString("base64url");
        this.repository.storeState(
            userId,
            sessionToken,
            state,
            verifier,
            filterShorts,
        );
        return this.google.authorizationUrl(state, digest(verifier));
    }

    consumeConnectionAttempt(userId: number): number | null {
        return this.database.requestLimits.consume(
            digest(`youtube-connect:${userId}`),
            { attempts: 5, windowMs: 10 * 60_000 },
        );
    }

    consumeState(
        userId: number,
        sessionToken: string,
        state: string,
    ): { verifier: string; filterShorts: boolean } {
        const row = this.repository.consumeState(userId, sessionToken, state);
        if (!row) {
            throw new ApplicationApiError(
                400,
                "This YouTube connection request expired. Connect again from Settings.",
            );
        }
        return row;
    }

    private async exclusive<T>(
        userId: number,
        action: () => Promise<T>,
    ): Promise<T> {
        if (this.stopped) {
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
            return await promise;
        } finally {
            this.active.delete(userId);
        }
    }

    async connect(
        userId: number,
        code: string,
        verifier: string,
        filterShorts: boolean,
    ): Promise<void> {
        await this.exclusive(userId, async () => {
            const tokens = await this.google.exchange(code, verifier);
            const channel = await this.google.channel(tokens.accessToken);
            this.database.connection.transaction(() => {
                this.repository.saveConnection(
                    userId,
                    channel,
                    tokens.refreshToken,
                );
                if (filterShorts) {
                    this.createShortsRule(userId);
                }
            })();
            await this.performSync(userId, tokens.accessToken);
        });
    }

    private youtubeFolderId(userId: number): number {
        return (
            this.database.folders.findRootFolderId(userId, "YouTube") ??
            this.database.folders.createFolder(userId, { name: "YouTube" }).id
        );
    }

    createShortsRule(userId: number): void {
        this.database.connection.transaction(() => {
            const folderId = this.youtubeFolderId(userId);
            const existing = this.database.rules
                .listRules(userId)
                .some((rule) => rule.enabled && isShortsRule(rule, folderId));
            if (!existing) {
                this.database.rules.createRule(
                    userId,
                    hideShortsRule(folderId),
                    "youtube",
                );
            }
        })();
    }

    // Called only with the complete, validated subscription snapshot. All feed
    // changes commit together.
    reconcile(userId: number, channels: YouTubeChannel[]): void {
        this.database.connection
            .transaction(() => {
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
            })
            .immediate();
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
        accessToken?: string,
    ): Promise<void> {
        try {
            const refreshToken = this.repository.startSync(userId);
            const token =
                accessToken ?? (await this.google.refresh(refreshToken));
            this.reconcile(userId, await this.google.subscriptions(token));
        } catch (error) {
            const message =
                error instanceof ApplicationApiError
                    ? error.message
                    : "YouTube sync could not finish. Your feeds have not " +
                      "changed. Try again later.";
            this.repository.syncFailed(userId, message);
            throw new ApplicationApiError(
                error instanceof ApplicationApiError ? error.status : 502,
                message,
            );
        }
    }

    private removeConnection(userId: number, removeFeeds: boolean): void {
        this.database.connection.transaction(() => {
            if (removeFeeds) {
                for (const { feedId } of this.repository.managedFeeds(userId)) {
                    this.database.feeds.deleteFeed(userId, feedId);
                }
                this.database.rules.deleteYouTubeRules(userId);
            }
            this.repository.removeConnection(userId);
        })();
        this.readers.publish(userId);
    }

    // Account deletion removes the connection by cascade. Keep only the
    // encrypted token until the transaction has committed.
    prepareRevocation(userId: number) {
        const encrypted = this.repository.encryptedRefreshToken(userId);
        if (encrypted === undefined) {
            return;
        }
        return () => this.google.revoke(this.cipher.decrypt(userId, encrypted));
    }

    async disconnect(userId: number, removeFeeds: boolean): Promise<void> {
        await this.exclusive(userId, async () => {
            await this.prepareRevocation(userId)?.();
            this.removeConnection(userId, removeFeeds);
        });
    }

    start(): void {
        const tick = () => {
            if (this.sweep || this.stopped) {
                return;
            }
            this.sweep = this.syncDue().finally(() => {
                this.sweep = undefined;
            });
        };
        tick();
        this.timer = setInterval(tick, 60_000);
        this.timer.unref();
    }

    private async syncDue(): Promise<void> {
        for (const userId of this.repository.dueAccounts()) {
            if (this.stopped) {
                break;
            }
            try {
                await this.exclusive(userId, () => this.performSync(userId));
            } catch {
                /* Status contains the recovery message; retry on the next scheduled attempt. */
            }
        }
    }

    async stop(): Promise<void> {
        this.stopped = true;
        clearInterval(this.timer);
        await Promise.allSettled([
            ...this.active.values(),
            ...(this.sweep !== undefined ? [this.sweep] : []),
        ]);
    }
}
