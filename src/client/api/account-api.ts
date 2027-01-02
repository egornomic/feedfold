import type { SendRequest } from "./api-contract.js";

// Authentication and account settings can load independently of the reader.
const webAuthn = () => import("@simplewebauthn/browser");

export function accountApi(request: SendRequest) {
    return {
        async session() {
            const body = await request("session", undefined);
            return body.user;
        },

        async login(username: string, password: string) {
            const body = await request("login", { username, password });
            return body.user;
        },

        async register(
            username: string,
            password: string,
            inviteCode?: string,
        ) {
            const body = await request("register", {
                username,
                password,
                inviteCode,
            });
            return body.user;
        },

        async registerWithPasskey(username: string, inviteCode?: string) {
            const { registrationId, options } = await request(
                "passkeySignupOptions",
                { username, inviteCode },
            );
            const { startRegistration } = await webAuthn();
            const response = await startRegistration({ optionsJSON: options });
            const session = await request("completePasskeySignup", {
                registrationId,
                response,
            });
            return session.user;
        },

        async loginWithPasskey() {
            const { ceremonyId, options } = await request(
                "passkeyAuthenticationOptions",
                undefined,
            );
            const { startAuthentication } = await webAuthn();
            const response = await startAuthentication({
                optionsJSON: options,
            });
            const session = await request("passkeyLogin", {
                ceremonyId,
                response,
            });
            return session.user;
        },

        logout: () => request("logout", undefined),

        async authConfig() {
            const [config, { browserSupportsWebAuthn }] = await Promise.all([
                request("authConfig", undefined),
                webAuthn(),
            ]);
            return {
                ...config,
                passkeysAvailable:
                    config.passkeysAvailable && browserSupportsWebAuthn(),
            };
        },

        invitations: () => request("invitations", undefined),
        createInvitation: (replaceId?: string) =>
            request(
                "createInvitation",
                replaceId === undefined ? {} : { replaceId },
            ),
        revokeInvitation: (id: string) => request("revokeInvitation", { id }),

        changePassword: (password: string) =>
            request("changePassword", { password }),

        removePassword: () => request("removePassword", undefined),

        deleteAccount: () => request("deleteAccount", undefined),

        passkeys: () => request("passkeys", undefined),

        async registerPasskey() {
            const { ceremonyId, options } = await request(
                "passkeyRegistrationOptions",
                undefined,
            );
            const { startRegistration } = await webAuthn();
            const response = await startRegistration({ optionsJSON: options });
            await request("registerPasskey", { ceremonyId, response });
        },

        renamePasskey: (id: string, name: string) =>
            request("renamePasskey", { id, name }),

        deletePasskey: (id: string) => request("deletePasskey", { id }),

        stepUpPassword: (operationId: string, password: string) =>
            request("stepUpPassword", { operationId, password }),

        async stepUpPasskey(operationId: string) {
            const { ceremonyId, options } = await request(
                "stepUpPasskeyOptions",
                { operationId },
            );
            const { startAuthentication } = await webAuthn();
            const response = await startAuthentication({
                optionsJSON: options,
            });
            await request("stepUpPasskey", { ceremonyId, response });
        },
    };
}
