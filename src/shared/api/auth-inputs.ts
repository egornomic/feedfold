import type {
    AuthenticationResponseJSON,
    RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import { z } from "zod";
import {
    INVITE_CODE_INPUT_MAX_LENGTH,
    LOGIN_USERNAME_MAX_LENGTH,
    PASSKEY_NAME_MAX_LENGTH,
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
    USERNAME_MAX_LENGTH,
    USERNAME_MIN_LENGTH,
    USERNAME_PATTERN,
} from "../auth.js";

const username = z
    .string()
    .trim()
    .min(
        USERNAME_MIN_LENGTH,
        `Use at least ${USERNAME_MIN_LENGTH} characters for the username.`,
    )
    .max(
        USERNAME_MAX_LENGTH,
        `Use no more than ${USERNAME_MAX_LENGTH} characters for the username.`,
    )
    .regex(
        USERNAME_PATTERN,
        "Use letters, numbers, dots, hyphens, or underscores; start and " +
            "end with a letter or number.",
    );
const loginUsername = z.string().trim().min(1).max(LOGIN_USERNAME_MAX_LENGTH);
const password = z
    .string()
    .min(
        PASSWORD_MIN_LENGTH,
        `Use at least ${PASSWORD_MIN_LENGTH} characters for the password.`,
    )
    .max(
        PASSWORD_MAX_LENGTH,
        `Use no more than ${PASSWORD_MAX_LENGTH} characters for the password.`,
    );
const currentPassword = z.string().min(1).max(PASSWORD_MAX_LENGTH);
const loginCredentials = z.object({
    username: loginUsername,
    password: currentPassword,
});
const inviteCode = z.string().max(INVITE_CODE_INPUT_MAX_LENGTH).optional();
const registrationCredentials = z.object({ username, password, inviteCode });
const passkeySignup = z.object({ username, inviteCode });
const passwordCredential = z.object({ password });
const operationId = z.string().min(32).max(128);
const passkeyId = z.string().min(1).max(2_048);

// Check the required fields for each browser response. Preserve the optional
// authenticator data and extensions for SimpleWebAuthn to verify.
const passkey = z.looseObject({
    id: passkeyId,
    rawId: passkeyId,
    type: z.literal("public-key"),
    clientExtensionResults: z.looseObject({}),
});
const registration: z.ZodType<
    RegistrationResponseJSON,
    RegistrationResponseJSON
> = passkey.extend({
    response: z.looseObject({
        clientDataJSON: z.string(),
        attestationObject: z.string(),
    }),
});
const authentication: z.ZodType<
    AuthenticationResponseJSON,
    AuthenticationResponseJSON
> = passkey.extend({
    response: z.looseObject({
        clientDataJSON: z.string(),
        authenticatorData: z.string(),
        signature: z.string(),
    }),
});
const stepUpPassword = z.object({
    operationId,
    password: currentPassword,
});
const stepUpOptions = z.object({ operationId });
const passkeyRename = z.object({
    name: z
        .string()
        .trim()
        .min(1, "Enter a name for the passkey.")
        .max(
            PASSKEY_NAME_MAX_LENGTH,
            `Use no more than ${PASSKEY_NAME_MAX_LENGTH} characters for the passkey name.`,
        ),
});

const invitationId = z.string().regex(/^[a-f0-9]{32}$/);

export const authInputs = {
    createInvitation: z.object({ replaceId: invitationId.optional() }),
    invitation: z.object({ id: invitationId }),
    loginCredentials,
    registrationCredentials,
    passkeySignup,
    passwordCredential,
    passkeySignupCeremony: z.object({
        registrationId: operationId,
        response: registration,
    }),
    passkeyRegistration: z.object({
        ceremonyId: operationId,
        response: registration,
    }),
    passkeyAuthentication: z.object({
        ceremonyId: operationId,
        response: authentication,
    }),
    stepUpPassword,
    stepUpOptions,
    passkey: z.object({ id: passkeyId }),
    passkeyRename,
};
