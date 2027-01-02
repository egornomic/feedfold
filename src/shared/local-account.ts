import type { ApiOutput } from "./api/operations.js";
import type { SessionUser } from "./auth.js";
import { YOUTUBE_SYNC_UNAVAILABLE } from "./youtube-sync.js";

export interface LocalAccount {
    session: ApiOutput<"session">;
    authConfig: ApiOutput<"authConfig">;
    passkeys: ApiOutput<"passkeys">;
    invitations: ApiOutput<"invitations">;
}

export function localAccount(user: SessionUser): LocalAccount {
    return {
        session: { user },
        authConfig: {
            registrationAvailable: false,
            registrationMode: "closed",
            passkeysAvailable: false,
        },
        invitations: {
            enabled: false,
            allowance: { kind: "limited", remaining: 0 },
            invitations: [],
        },
        passkeys: { passkeys: [], hasPassword: false },
    };
}

// The demo and native app each have a single reader. Only the hosted app can change accounts.
export function localAccountOperations(
    account: LocalAccount,
    unavailable: () => never,
) {
    const session = () => account.session;
    return {
        session,
        login: session,
        register: session,
        authConfig: () => account.authConfig,
        invitations: () => account.invitations,
        passkeys: () => account.passkeys,
        logout: () => undefined,
        deleteAccount: unavailable,
        createInvitation: unavailable,
        revokeInvitation: unavailable,
        changePassword: unavailable,
        removePassword: unavailable,
        passkeySignupOptions: unavailable,
        completePasskeySignup: unavailable,
        stepUpPassword: unavailable,
        stepUpPasskeyOptions: unavailable,
        stepUpPasskey: unavailable,
        passkeyRegistrationOptions: unavailable,
        registerPasskey: unavailable,
        renamePasskey: unavailable,
        deletePasskey: unavailable,
        passkeyAuthenticationOptions: unavailable,
        passkeyLogin: unavailable,
        youtubeStatus: () => YOUTUBE_SYNC_UNAVAILABLE,
        connectYouTube: unavailable,
        disconnectYouTube: unavailable,
    };
}
