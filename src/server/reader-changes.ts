import type { ApiInput } from "../shared/api/operations.js";

type ReaderListener = (
    sourceReaderId?: string,
    change?: ApiInput<"updateArticleState">,
) => void;

export class ReaderChanges {
    private readonly listeners = new Map<number, Set<ReaderListener>>();
    private readonly versions = new Map<number, string>();

    version(userId: number): string {
        let version = this.versions.get(userId);
        if (!version) {
            version = crypto.randomUUID();
            this.versions.set(userId, version);
        }
        return version;
    }

    forgetVersion(userId: number): void {
        this.versions.delete(userId);
    }

    subscribe(userId: number, listener: ReaderListener): () => void {
        const listeners =
            this.listeners.get(userId) ?? new Set<ReaderListener>();
        listeners.add(listener);
        this.listeners.set(userId, listeners);
        return () => {
            listeners.delete(listener);
            if (listeners.size === 0) {
                this.listeners.delete(userId);
            }
        };
    }

    publish(
        userId: number,
        sourceReaderId?: string,
        change?: ApiInput<"updateArticleState">,
    ): void {
        this.forgetVersion(userId);
        for (const listener of this.listeners.get(userId) ?? []) {
            try {
                listener(sourceReaderId, change);
            } catch {
                // One disconnected client must not block other readers.
            }
        }
    }
}
