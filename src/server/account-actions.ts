import type { AppDatabase } from "./database.js";
import { SessionRequiredError } from "./errors.js";
import type { AuthService } from "./features/auth/service.js";
import type { LoginSession } from "./features/auth/sessions.js";
import type { YouTubeService } from "./features/youtube/service.js";
import { writeTransaction } from "./sqlite.js";

export function accountActions(
    {
        database,
        authService,
        youtubeService,
    }: {
        database: AppDatabase;
        authService: AuthService;
        youtubeService?: YouTubeService;
    },
    onRevocationFailure: () => void,
) {
    return {
        logout({ user, token }: LoginSession, deviceId: string | null) {
            writeTransaction(database.connection, () => {
                if (deviceId) {
                    database.ai.deleteDeviceAiCredentials(user.id, deviceId);
                }
                authService.sessions.end(token);
            });
        },
        deleteAccount(userId: number) {
            // Google cannot roll back a revocation if the local deletion fails.
            const revoke = writeTransaction(database.connection, () => {
                const revokeAccess = youtubeService?.prepareRevocation(
                    userId,
                    onRevocationFailure,
                );
                if (!database.auth.deleteAccount(userId)) {
                    throw new SessionRequiredError();
                }
                return revokeAccess;
            });
            database.readers.forgetVersion(userId);
            revoke?.();
        },
    };
}
