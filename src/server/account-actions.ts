import type { AppDatabase } from "./database.js";
import { ApplicationApiError } from "./errors.js";
import type { AuthService } from "./features/auth/service.js";
import type { LoginSession } from "./features/auth/sessions.js";
import type { YouTubeService } from "./features/youtube/service.js";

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
    const logout = database.connection.transaction(
        ({ user, token }: LoginSession, deviceId: string) => {
            database.ai.deleteDeviceAiCredentials(user.id, deviceId);
            authService.sessions.end(token);
        },
    );

    const removeAccount = database.connection.transaction((userId: number) => {
        const revoke = youtubeService?.prepareRevocation(userId);
        if (!database.auth.deleteAccount(userId)) {
            throw new ApplicationApiError(401, "Sign in to continue.");
        }
        return revoke;
    });

    return {
        logout,
        async deleteAccount(userId: number) {
            // Google cannot roll back a revocation if the local deletion fails.
            const revoke = removeAccount.immediate(userId);
            try {
                await revoke?.();
            } catch {
                onRevocationFailure();
            }
        },
    };
}
