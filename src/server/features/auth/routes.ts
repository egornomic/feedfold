import type {
    AuthenticationResponseJSON,
    RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { authInputs } from "../../../shared/api/auth-inputs.js";
import { OperationForbiddenError } from "../../errors.js";
import type { RequestSession } from "../../http/access.js";
import {
    browserDeviceId,
    publicRoute,
    recentAuthRoute,
} from "../../http/routes.js";
import {
    limited,
    publicOrigin,
    secureRequest,
    sessionCookie,
    sessionToken,
} from "../../http/session.js";
import { QuotaExceededError } from "../../quota.js";
import type { AuthService } from "./service.js";
import type { LoginSession } from "./sessions.js";

const {
    loginCredentials,
    registrationCredentials,
    passkeySignup,
    passwordCredential,
    passkeyCeremony,
    passkeySignupCeremony,
    stepUpPassword,
    stepUpOptions,
    passkeyId,
    passkeyRename,
} = authInputs;

function passkeysAvailable(origin: URL): boolean {
    return (
        origin.protocol === "https:" ||
        origin.hostname === "localhost" ||
        origin.hostname.endsWith(".localhost")
    );
}

function webAuthnContext(
    request: FastifyRequest,
    configuredOrigin: string | undefined,
) {
    const origin = publicOrigin(request, configuredOrigin);
    return { origin: origin.origin, rpId: origin.hostname };
}

function registrationClosed(
    reply: FastifyReply,
    authService: AuthService,
): FastifyReply {
    return authService.registrationQuotaReached()
        ? reply.code(429).send({
              error: "This feedfold server is not accepting more accounts.",
              code: "quota_exceeded",
          })
        : reply
              .code(403)
              .send({ error: "Account creation is closed on this server." });
}

export async function authRoutes(
    app: FastifyInstance,
    {
        authService,
        session,
        beforeLogout,
        configuredOrigin,
        beforeDeleteAccount,
        readerVersion,
    }: {
        authService: AuthService;
        session: RequestSession;
        beforeLogout: (id: number, deviceId: string) => void;
        configuredOrigin?: string;
        readerVersion: (id: number) => string;
        beforeDeleteAccount?: (userId: number) => Promise<void>;
    },
): Promise<void> {
    const sessionData = (user: LoginSession["user"]) => ({
        user: {
            id: user.publicId,
            username: user.username,
            hasPassword: user.hasPassword,
        },
        readerVersion: readerVersion(user.id),
    });

    function sendSession(
        reply: FastifyReply,
        request: FastifyRequest,
        session: LoginSession,
    ): FastifyReply {
        return reply
            .header(
                "Set-Cookie",
                sessionCookie(
                    session.token,
                    secureRequest(request, configuredOrigin),
                ),
            )
            .send(sessionData(session.user));
    }

    app.get("/api/auth/config", publicRoute, async (request) => ({
        registrationAvailable: authService.registrationAvailable(),
        registrationMode: authService.registrationMode,
        passkeysAvailable: passkeysAvailable(
            publicOrigin(request, configuredOrigin),
        ),
    }));

    app.post("/api/auth/login", publicRoute, async (request, reply) => {
        const body = loginCredentials.parse(request.body);
        const rateLimited = limited(
            reply,
            authService.limits.login(request.ip, body.username),
        );
        if (rateLimited) {
            return rateLimited;
        }
        const session = await authService.login(body.username, body.password);
        if (!session) {
            return reply
                .code(401)
                .send({ error: "The username or password is incorrect." });
        }
        authService.limits.loginSucceeded(request.ip, session.user.username);
        return sendSession(reply, request, session);
    });

    app.post("/api/auth/register", publicRoute, async (request, reply) => {
        const rateLimited = limited(
            reply,
            authService.limits.registration(request.ip),
        );
        if (rateLimited) {
            return rateLimited;
        }
        const body = registrationCredentials.parse(request.body);
        if (!authService.registrationAvailable()) {
            return registrationClosed(reply, authService);
        }
        const session = await authService.register(
            body.username,
            body.password,
            body.inviteCode,
        );
        if (!session) {
            if (!authService.registrationAvailable()) {
                return registrationClosed(reply, authService);
            }
            return reply.code(409).send({
                error: "The account could not be created. Choose another name or try again.",
            });
        }
        return sendSession(reply.code(201), request, session);
    });

    app.post(
        "/api/auth/register/passkey/options",
        publicRoute,
        async (request, reply) => {
            const rateLimited = limited(
                reply,
                authService.limits.registration(request.ip),
            );
            if (rateLimited) {
                return rateLimited;
            }
            const body = passkeySignup.parse(request.body);
            const context = webAuthnContext(request, configuredOrigin);
            if (!passkeysAvailable(new URL(context.origin))) {
                return reply
                    .code(400)
                    .send({ error: "Passkeys require HTTPS or localhost." });
            }
            if (!authService.registrationAvailable()) {
                return registrationClosed(reply, authService);
            }
            const result = await authService.passkeySignupOptions(
                body.username,
                context,
                body.inviteCode,
            );
            if (!result) {
                if (!authService.registrationAvailable()) {
                    return registrationClosed(reply, authService);
                }
                return reply.code(409).send({
                    error:
                        "The account could not be created. Choose another " +
                        "name or try again.",
                });
            }
            return result;
        },
    );

    app.post(
        "/api/auth/register/passkey",
        publicRoute,
        async (request, reply) => {
            const body = passkeySignupCeremony.parse(request.body);
            try {
                const session = await authService.completePasskeySignup(
                    body.registrationId,
                    body.response as unknown as RegistrationResponseJSON,
                );
                if (!session) {
                    if (!authService.registrationAvailable()) {
                        return registrationClosed(reply, authService);
                    }
                    throw new Error("Passkey signup failed");
                }
                return sendSession(reply.code(201), request, session);
            } catch (error) {
                if (
                    error instanceof QuotaExceededError ||
                    error instanceof OperationForbiddenError
                ) {
                    throw error;
                }
                return reply.code(400).send({
                    error: "The account could not be created. Try again.",
                });
            }
        },
    );

    app.get("/api/auth/invitations", async (request) => {
        const { user } = session(request);
        return authService.invitations.overview(user.id);
    });

    app.post("/api/auth/invitations", async (request, reply) => {
        const { user } = session(request);
        const body = z
            .object({
                replaceId: z
                    .string()
                    .regex(/^[a-f0-9]{32}$/)
                    .optional(),
            })
            .parse(request.body ?? {});
        return reply
            .code(201)
            .send(authService.invitations.create(user.id, body.replaceId));
    });

    app.delete("/api/auth/invitations/:id", async (request, reply) => {
        const { user } = session(request);
        const { id } = z
            .object({ id: z.string().regex(/^[a-f0-9]{32}$/) })
            .parse(request.params);
        authService.invitations.revoke(user.id, id);
        return reply.code(204).send();
    });

    app.get("/api/auth/session", publicRoute, async (request, reply) => {
        const user = authService.sessions.verify(
            sessionToken(request.headers.cookie),
        )?.user;
        if (!user) {
            return reply.code(401).send({ error: "Sign in to continue." });
        }
        return sessionData(user);
    });

    app.post("/api/auth/logout", async (request, reply) => {
        const { user, token } = session(request);
        beforeLogout(user.id, browserDeviceId(request));
        authService.sessions.end(token);
        return reply
            .header(
                "Set-Cookie",
                sessionCookie(null, secureRequest(request, configuredOrigin)),
            )
            .code(204)
            .send();
    });

    app.post("/api/auth/step-up/password", async (request, reply) => {
        const { token } = session(request);
        const rateLimited = limited(reply, authService.limits.stepUp(token));
        if (rateLimited) {
            return rateLimited;
        }
        const body = stepUpPassword.parse(request.body);
        if (
            !(await authService.sessions.stepUpWithPassword(
                token,
                body.operationId,
                body.password,
            ))
        ) {
            return reply
                .code(401)
                .send({ error: "Authentication failed. Try again." });
        }
        authService.limits.stepUpSucceeded(token);
        return reply.code(204).send();
    });

    app.post("/api/auth/step-up/passkey/options", async (request, reply) => {
        const { token } = session(request);
        const rateLimited = limited(reply, authService.limits.stepUp(token));
        if (rateLimited) {
            return rateLimited;
        }
        const body = stepUpOptions.parse(request.body);
        const context = webAuthnContext(request, configuredOrigin);
        if (!passkeysAvailable(new URL(context.origin))) {
            return reply
                .code(400)
                .send({ error: "Passkeys require HTTPS or localhost." });
        }
        const result = await authService.passkeys.stepUpOptions(
            token,
            body.operationId,
            context,
        );
        if (!result) {
            return reply
                .code(401)
                .send({ error: "Authentication failed. Try again." });
        }
        return result;
    });

    app.post("/api/auth/step-up/passkey", async (request, reply) => {
        const { token } = session(request);
        const body = passkeyCeremony.parse(request.body);
        try {
            if (
                !(await authService.passkeys.verifyStepUp(
                    token,
                    body.ceremonyId,
                    body.response as unknown as AuthenticationResponseJSON,
                ))
            ) {
                throw new Error("Step-up failed");
            }
            authService.limits.stepUpSucceeded(token);
            return reply.code(204).send();
        } catch {
            return reply
                .code(401)
                .send({ error: "Authentication failed. Try again." });
        }
    });

    app.put("/api/auth/password", recentAuthRoute, async (request, reply) => {
        const { user, token } = session(request);
        const body = passwordCredential.parse(request.body);
        await authService.setPassword(user.id, token, body.password);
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
        await beforeDeleteAccount?.(user.id);
        if (!authService.deleteAccount(user.id)) {
            return reply.code(401).send({ error: "Sign in to continue." });
        }
        return reply
            .header(
                "Set-Cookie",
                sessionCookie(null, secureRequest(request, configuredOrigin)),
            )
            .code(204)
            .send();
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
            if (!passkeysAvailable(new URL(context.origin))) {
                return reply
                    .code(400)
                    .send({ error: "Passkeys require HTTPS or localhost." });
            }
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
        const body = passkeyCeremony.parse(request.body);
        try {
            const passkey = await authService.passkeys.register(
                user.id,
                body.ceremonyId,
                body.response as unknown as RegistrationResponseJSON,
            );
            if (!passkey) {
                throw new Error("Passkey verification failed");
            }
            return reply.code(201).send({ passkey });
        } catch {
            return reply.code(400).send({
                error: "The passkey could not be verified. Try again.",
            });
        }
    });

    app.patch("/api/auth/passkeys/:id", async (request, reply) => {
        const { user } = session(request);
        const id = passkeyId.parse((request.params as { id?: unknown }).id);
        const body = passkeyRename.parse(request.body);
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
            const id = passkeyId.parse((request.params as { id?: unknown }).id);
            if (!authService.passkeys.delete(user.id, id)) {
                return reply
                    .code(404)
                    .send({ error: "That passkey no longer exists." });
            }
            return reply.code(204).send();
        },
    );

    app.post(
        "/api/auth/passkey/options",
        publicRoute,
        async (request, reply) => {
            const rateLimited = limited(
                reply,
                authService.limits.login(request.ip),
            );
            if (rateLimited) {
                return rateLimited;
            }
            const context = webAuthnContext(request, configuredOrigin);
            if (!passkeysAvailable(new URL(context.origin))) {
                return reply
                    .code(400)
                    .send({ error: "Passkeys require HTTPS or localhost." });
            }
            return authService.passkeys.authenticationOptions(context);
        },
    );

    app.post("/api/auth/passkey", publicRoute, async (request, reply) => {
        const body = passkeyCeremony.parse(request.body);
        const rateLimited = limited(
            reply,
            authService.limits.passkeyAccount(body.response.id),
        );
        if (rateLimited) {
            return rateLimited;
        }
        try {
            const session = await authService.passkeys.authenticate(
                body.ceremonyId,
                body.response as unknown as AuthenticationResponseJSON,
            );
            if (!session) {
                throw new Error("Passkey verification failed");
            }
            authService.limits.loginSucceeded(
                request.ip,
                session.user.username,
            );
            return sendSession(reply, request, session);
        } catch {
            return reply.code(401).send({
                error: "The passkey could not sign you in. Try again.",
            });
        }
    });
}
