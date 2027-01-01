import type {
    AuthenticationResponseJSON,
    RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authInputs } from "../../../shared/api/auth-inputs.js";
import { ApplicationApiError, InvalidRequestError } from "../../errors.js";
import type { RequestSession } from "../../http/access.js";
import { browserDeviceId, recentAuthRoute } from "../../http/routes.js";
import {
    checkLimit,
    secureRequest,
    sessionCookie,
    webAuthnContext,
} from "../../http/session.js";
import type { AuthService } from "./service.js";

const VERIFICATION_FAILED = "Authentication failed. Try again.";

export interface AccountRouteOptions {
    authService: AuthService;
    session: RequestSession;
    closeExpiredSessions: (request: FastifyRequest) => void;
    beforeLogout: (id: number, deviceId: string) => void;
    configuredOrigin?: string;
    beforeDeleteAccount: (userId: number) => Promise<void>;
}

export function accountRoutes(
    app: FastifyInstance,
    {
        authService,
        session,
        closeExpiredSessions,
        beforeLogout,
        beforeDeleteAccount,
        configuredOrigin,
    }: AccountRouteOptions,
) {
    function finishStepUp(
        token: string,
        verified: boolean,
        reply: FastifyReply,
    ) {
        if (!verified) {
            throw new ApplicationApiError(401, VERIFICATION_FAILED);
        }
        authService.limits.stepUpSucceeded(token);
        return reply.code(204).send();
    }

    function clearSession(request: FastifyRequest, reply: FastifyReply) {
        // Other tabs must recheck the session as soon as it ends.
        closeExpiredSessions(request);
        return reply
            .header(
                "Set-Cookie",
                sessionCookie(null, secureRequest(request, configuredOrigin)),
            )
            .code(204)
            .send();
    }

    app.get("/api/auth/invitations", async (request) => {
        const { user } = session(request);
        return authService.invitations.overview(user.id);
    });

    app.post("/api/auth/invitations", async (request, reply) => {
        const { user } = session(request);
        const body = authInputs.createInvitation.parse(request.body ?? {});
        return reply
            .code(201)
            .send(authService.invitations.create(user.id, body.replaceId));
    });

    app.delete("/api/auth/invitations/:id", async (request, reply) => {
        const { user } = session(request);
        const { id } = authInputs.invitation.parse(request.params);
        authService.invitations.revoke(user.id, id);
        return reply.code(204).send();
    });

    app.post("/api/auth/logout", async (request, reply) => {
        const { user, token } = session(request);
        beforeLogout(user.id, browserDeviceId(request));
        authService.sessions.end(token);
        return clearSession(request, reply);
    });

    app.post("/api/auth/step-up/password", async (request, reply) => {
        const { token } = session(request);
        checkLimit(reply, authService.limits.stepUp(token));
        const body = authInputs.stepUpPassword.parse(request.body);
        const verified = await authService.sessions.stepUpWithPassword(
            token,
            body.operationId,
            body.password,
        );
        return finishStepUp(token, verified, reply);
    });

    app.post("/api/auth/step-up/passkey/options", async (request, reply) => {
        const { token } = session(request);
        checkLimit(reply, authService.limits.stepUp(token));
        const body = authInputs.stepUpOptions.parse(request.body);
        const context = webAuthnContext(request, configuredOrigin);
        const result = await authService.passkeys.stepUpOptions(
            token,
            body.operationId,
            context,
        );
        if (!result) {
            throw new ApplicationApiError(401, VERIFICATION_FAILED);
        }
        return result;
    });

    app.post("/api/auth/step-up/passkey", async (request, reply) => {
        const { token } = session(request);
        const body = authInputs.passkeyCeremony.parse(request.body);
        const verified = await authService.passkeys.verifyStepUp(
            token,
            body.ceremonyId,
            body.response as unknown as AuthenticationResponseJSON,
        );
        return finishStepUp(token, verified, reply);
    });

    app.put("/api/auth/password", recentAuthRoute, async (request, reply) => {
        const { user, token } = session(request);
        const body = authInputs.passwordCredential.parse(request.body);
        await authService.setPassword(user.id, token, body.password);
        closeExpiredSessions(request);
        return reply.code(204).send();
    });

    app.delete(
        "/api/auth/password",
        recentAuthRoute,
        async (request, reply) => {
            const { user } = session(request);
            await authService.removePassword(user.id);
            return reply.code(204).send();
        },
    );

    app.delete("/api/auth/account", recentAuthRoute, async (request, reply) => {
        const { user } = session(request);
        await beforeDeleteAccount(user.id);
        if (!authService.deleteAccount(user.id)) {
            return reply.code(401).send({ error: "Sign in to continue." });
        }
        return clearSession(request, reply);
    });

    app.get("/api/auth/passkeys", async (request) => {
        const { user } = session(request);
        return {
            passkeys: authService.passkeys.list(user.id),
            hasPassword: user.hasPassword,
        };
    });

    app.post(
        "/api/auth/passkeys/options",
        recentAuthRoute,
        async (request, reply) => {
            const { user } = session(request);
            const context = webAuthnContext(request, configuredOrigin);
            const result = await authService.passkeys.registrationOptions(
                user.id,
                context,
            );
            if (!result) {
                return reply.code(401).send({ error: "Sign in to continue." });
            }
            return result;
        },
    );

    app.post("/api/auth/passkeys", recentAuthRoute, async (request, reply) => {
        const { user } = session(request);
        const body = authInputs.passkeyCeremony.parse(request.body);
        const passkey = await authService.passkeys.register(
            user.id,
            body.ceremonyId,
            body.response as unknown as RegistrationResponseJSON,
        );
        if (!passkey) {
            throw new InvalidRequestError(
                "The passkey could not be verified. Try again.",
            );
        }
        return reply.code(201).send({ passkey });
    });

    app.patch("/api/auth/passkeys/:id", async (request, reply) => {
        const { user } = session(request);
        const { id } = authInputs.passkey.parse(request.params);
        const body = authInputs.passkeyRename.parse(request.body);
        const passkey = authService.passkeys.rename(user.id, id, body.name);
        return passkey
            ? { passkey }
            : reply.code(404).send({ error: "That passkey no longer exists." });
    });

    app.delete(
        "/api/auth/passkeys/:id",
        recentAuthRoute,
        async (request, reply) => {
            const { user } = session(request);
            const { id } = authInputs.passkey.parse(request.params);
            if (!authService.passkeys.delete(user.id, id)) {
                return reply
                    .code(404)
                    .send({ error: "That passkey no longer exists." });
            }
            return reply.code(204).send();
        },
    );
}
