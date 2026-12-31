import { randomBytes } from "node:crypto";
import {
    type AuthenticationResponseJSON,
    generateAuthenticationOptions,
    generateRegistrationOptions,
    type RegistrationResponseJSON,
    verifyAuthenticationResponse,
    verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { PasskeySummary } from "../../../shared/api/operations.js";
import { now } from "../../sqlite.js";
import type {
    NewPasskey,
    StoredAuthChallenge,
    StoredPasskey,
} from "./passkey-repository.js";
import type { AuthRepository } from "./repository.js";
import {
    type AuthSessions,
    challengeExpiry,
    type LoginSession,
    lastSignInMethodError,
    tokenHash,
} from "./sessions.js";
export interface WebAuthnContext {
    origin: string;
    rpId: string;
}

function passkeySummary(passkey: NewPasskey): PasskeySummary {
    return {
        id: passkey.id,
        name: passkey.name,
        createdAt: passkey.createdAt,
        lastUsedAt: passkey.lastUsedAt,
        deviceType: passkey.deviceType,
        backedUp: passkey.backedUp,
    };
}

function credentialDescriptor({ id, transports }: StoredPasskey) {
    return { id, transports };
}

export function newPasskeyOptions(
    context: WebAuthnContext,
    username: string,
    handle: Buffer,
    passkeys: StoredPasskey[] = [],
) {
    return generateRegistrationOptions({
        rpName: "feedfold",
        rpID: context.rpId,
        userID: new Uint8Array(handle),
        userName: username,
        userDisplayName: username,
        attestationType: "none",
        excludeCredentials: passkeys.map(credentialDescriptor),
        authenticatorSelection: {
            residentKey: "required",
            userVerification: "required",
        },
    });
}

export async function verifyNewPasskey(
    challenge: WebAuthnContext & { challenge: string },
    response: RegistrationResponseJSON,
): Promise<NewPasskey | null> {
    const verification = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge.challenge,
        expectedOrigin: challenge.origin,
        expectedRPID: challenge.rpId,
        requireUserVerification: true,
    }).catch(() => null);
    if (!verification?.verified || !verification.registrationInfo) {
        return null;
    }
    const { credential, credentialBackedUp, credentialDeviceType } =
        verification.registrationInfo;
    const createdAt = now();
    return {
        id: credential.id,
        name: credentialBackedUp ? "Synced passkey" : "Device passkey",
        publicKey: Buffer.from(credential.publicKey),
        counter: credential.counter,
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
        transports: credential.transports ?? [],
        createdAt,
        lastUsedAt: null,
    };
}

export class Passkeys {
    constructor(
        private readonly repository: AuthRepository,
        private readonly sessions: AuthSessions,
    ) {}

    async stepUpOptions(
        token: string,
        operationId: string,
        context: WebAuthnContext,
    ) {
        const session = this.sessions.verify(token);
        if (!session) {
            return null;
        }
        const operationHash = tokenHash(operationId);
        const operation = this.repository.authOperation(
            operationHash,
            session.tokenHash,
            now(),
        );
        if (!operation) {
            return null;
        }
        const passkeys = this.repository.passkeys
            .list(session.user.id)
            .filter((passkey) => operation.passkeyIds.includes(passkey.id));
        if (passkeys.length === 0) {
            return null;
        }
        const options = await generateAuthenticationOptions({
            rpID: context.rpId,
            userVerification: "required",
            allowCredentials: passkeys.map(credentialDescriptor),
        });
        const ceremonyId = this.storeChallenge(
            "step-up-authentication",
            options.challenge,
            context,
            session.user.id,
            session.tokenHash,
            operationHash,
        );
        return { ceremonyId, options };
    }

    async verifyStepUp(
        token: string,
        ceremonyId: string,
        response: AuthenticationResponseJSON,
    ): Promise<boolean> {
        const session = this.sessions.verify(token);
        const challenge = this.consumeChallenge(
            ceremonyId,
            "step-up-authentication",
        );
        if (
            !session ||
            !challenge ||
            challenge.sessionHash !== session.tokenHash ||
            !challenge.operationIdHash
        ) {
            return false;
        }
        const operation = this.repository.authOperation(
            challenge.operationIdHash,
            session.tokenHash,
            now(),
        );
        const passkey = this.repository.passkeys.find(response.id);
        if (
            !operation ||
            !passkey ||
            passkey.userId !== session.user.id ||
            !operation.passkeyIds.includes(passkey.id)
        ) {
            return false;
        }
        const verified = await this.verifyPasskeyResponse(
            passkey,
            response,
            challenge,
        );
        if (!verified) {
            return false;
        }
        return this.repository.markSessionRecentlyAuthenticated(
            session.tokenHash,
            now(),
        );
    }

    list(userId: number): PasskeySummary[] {
        return this.repository.passkeys.list(userId).map(passkeySummary);
    }

    async registrationOptions(userId: number, context: WebAuthnContext) {
        const user = this.repository.findEnabledUser(userId);
        if (!user) {
            return null;
        }
        const passkeys = this.repository.passkeys.list(userId);
        const options = await newPasskeyOptions(
            context,
            user.username,
            user.webauthnUserId,
            passkeys,
        );
        const ceremonyId = this.storeChallenge(
            "passkey-registration",
            options.challenge,
            context,
            userId,
        );
        return { ceremonyId, options };
    }

    async register(
        userId: number,
        ceremonyId: string,
        response: RegistrationResponseJSON,
    ): Promise<PasskeySummary | null> {
        const challenge = this.consumeChallenge(
            ceremonyId,
            "passkey-registration",
        );
        if (!challenge || challenge.userId !== userId) {
            return null;
        }
        const passkey = await verifyNewPasskey(challenge, response);
        if (!passkey) {
            return null;
        }
        this.repository.passkeys.insert(userId, passkey);
        return passkeySummary(passkey);
    }

    async authenticationOptions(context: WebAuthnContext) {
        const options = await generateAuthenticationOptions({
            rpID: context.rpId,
            userVerification: "required",
        });
        const ceremonyId = this.storeChallenge(
            "passkey-authentication",
            options.challenge,
            context,
            null,
        );
        return { ceremonyId, options };
    }

    private async verifyPasskeyResponse(
        passkey: StoredPasskey,
        response: AuthenticationResponseJSON,
        challenge: StoredAuthChallenge,
    ): Promise<boolean> {
        const verification = await verifyAuthenticationResponse({
            response,
            expectedChallenge: challenge.challenge,
            expectedOrigin: challenge.origin,
            expectedRPID: challenge.rpId,
            credential: {
                id: passkey.id,
                publicKey: new Uint8Array(passkey.publicKey),
                counter: passkey.counter,
                transports: passkey.transports,
            },
            requireUserVerification: true,
        }).catch(() => null);
        if (!verification?.verified) {
            return false;
        }
        const { newCounter, credentialBackedUp, credentialDeviceType } =
            verification.authenticationInfo;
        this.repository.passkeys.recordUse(
            passkey.id,
            newCounter,
            credentialDeviceType,
            credentialBackedUp,
            now(),
        );
        return true;
    }

    async authenticate(
        ceremonyId: string,
        response: AuthenticationResponseJSON,
    ): Promise<LoginSession | null> {
        const challenge = this.consumeChallenge(
            ceremonyId,
            "passkey-authentication",
        );
        const passkey = this.repository.passkeys.find(response.id);
        if (
            !challenge ||
            !passkey ||
            !(await this.verifyPasskeyResponse(passkey, response, challenge))
        ) {
            return null;
        }
        const user = this.repository.findEnabledUser(passkey.userId);
        return user ? this.sessions.create(user) : null;
    }

    delete(userId: number, id: string): boolean {
        const result = this.repository.passkeys.delete(userId, id);
        if (result === "last-sign-in-method") {
            throw lastSignInMethodError();
        }
        return result === "deleted";
    }

    rename(userId: number, id: string, name: string): PasskeySummary | null {
        if (!this.repository.passkeys.rename(userId, id, name)) {
            return null;
        }
        const passkey = this.repository.passkeys.find(id);
        return passkey ? passkeySummary(passkey) : null;
    }

    private storeChallenge(
        kind: StoredAuthChallenge["kind"],
        challenge: string,
        context: WebAuthnContext,
        userId: number | null,
        sessionHash: string | null = null,
        operationIdHash: string | null = null,
    ): string {
        const ceremonyId = randomBytes(32).toString("base64url");
        this.repository.passkeys.storeChallenge({
            idHash: tokenHash(ceremonyId),
            challenge,
            kind,
            userId,
            sessionHash,
            operationIdHash,
            origin: context.origin,
            rpId: context.rpId,
            expiresAt: challengeExpiry(),
        });
        return ceremonyId;
    }

    private consumeChallenge(
        ceremonyId: string,
        kind: StoredAuthChallenge["kind"],
    ): StoredAuthChallenge | null {
        return this.repository.passkeys.consumeChallenge(
            tokenHash(ceremonyId),
            kind,
            now(),
        );
    }
}
