import type {
    AuthenticationResponseJSON,
    RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authInputs } from "../../../shared/api/auth-inputs.js";
import { ApplicationApiError, InvalidRequestError } from "../../errors.js";
import { publicRoute } from "../../http/routes.js";
import {
    checkLimit,
    passkeysAvailable,
    publicOrigin,
    secureRequest,
    sessionCookie,
    sessionToken,
    webAuthnContext,
} from "../../http/session.js";
import { type AccountRouteOptions, accountRoutes } from "./account-routes.js";
import type { LoginSession } from "./sessions.js";

export async function authRoutes(
    app: FastifyInstance,
    options: AccountRouteOptions & { readerVersion: (id: number) => string },
): Promise<void> {
    accountRoutes(app, options);
    const { authService, readerVersion, configuredOrigin } = options;

    function registrationConflict(): never {
        // Another signup may have taken the last slot while credentials were verified.
        authService.assertRegistrationAvailable();
        throw new ApplicationApiError(
            409,
            "The account could not be created. Choose another name or try again.",
        );
    }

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
        const body = authInputs.loginCredentials.parse(request.body);
        checkLimit(reply, authService.limits.login(request.ip, body.username));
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
        checkLimit(reply, authService.limits.registration(request.ip));
        const body = authInputs.registrationCredentials.parse(request.body);
        const session = await authService.register(
            body.username,
            body.password,
            body.inviteCode,
        );
        if (!session) {
            registrationConflict();
        }
        return sendSession(reply.code(201), request, session);
    });

    app.post(
        "/api/auth/register/passkey/options",
        publicRoute,
        async (request, reply) => {
            checkLimit(reply, authService.limits.registration(request.ip));
            const body = authInputs.passkeySignup.parse(request.body);
            const context = webAuthnContext(request, configuredOrigin);
            const result = await authService.passkeySignupOptions(
                body.username,
                context,
                body.inviteCode,
            );
            if (!result) {
                registrationConflict();
            }
            return result;
        },
    );

    app.post(
        "/api/auth/register/passkey",
        publicRoute,
        async (request, reply) => {
            const body = authInputs.passkeySignupCeremony.parse(request.body);
            const session = await authService.completePasskeySignup(
                body.registrationId,
                body.response as unknown as RegistrationResponseJSON,
            );
            if (!session) {
                authService.assertRegistrationAvailable();
                throw new InvalidRequestError(
                    "The account could not be created. Try again.",
                );
            }
            return sendSession(reply.code(201), request, session);
        },
    );

    app.get("/api/auth/session", publicRoute, async (request, reply) => {
        const user = authService.sessions.verify(
            sessionToken(request.headers.cookie),
        )?.user;
        if (!user) {
            return reply.code(401).send({ error: "Sign in to continue." });
        }
        return sessionData(user);
    });

    app.post(
        "/api/auth/passkey/options",
        publicRoute,
        async (request, reply) => {
            checkLimit(reply, authService.limits.login(request.ip));
            const context = webAuthnContext(request, configuredOrigin);
            return authService.passkeys.authenticationOptions(context);
        },
    );

    app.post("/api/auth/passkey", publicRoute, async (request, reply) => {
        const body = authInputs.passkeyCeremony.parse(request.body);
        checkLimit(reply, authService.limits.passkeyAccount(body.response.id));
        const session = await authService.passkeys.authenticate(
            body.ceremonyId,
            body.response as unknown as AuthenticationResponseJSON,
        );
        if (!session) {
            throw new ApplicationApiError(
                401,
                "The passkey could not sign you in. Try again.",
            );
        }
        authService.limits.loginSucceeded(request.ip, session.user.username);
        return sendSession(reply, request, session);
    });
}
