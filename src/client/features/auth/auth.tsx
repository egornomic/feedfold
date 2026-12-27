import {
    browserSupportsWebAuthn,
    startAuthentication,
    startRegistration,
} from "@simplewebauthn/browser";
import { KeyRound, LoaderCircle, LogIn, UserPlus, X } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import type { ApiOutput } from "../../../shared/api/operations.js";
import {
    INVITE_CODE_INPUT_MAX_LENGTH,
    INVITE_CODE_LENGTH,
    INVITE_CODE_PATTERN_SOURCE,
    normalizeInviteCode,
    USERNAME_MAX_LENGTH,
    USERNAME_MIN_LENGTH,
    USERNAME_PATTERN_SOURCE,
} from "../../../shared/auth.js";
import type { SessionUser } from "../../../shared/types.js";
import { api, appUrl, errorMessage } from "../../api/api.js";
import { useRequestMutation } from "../../api/use-request-mutation.js";
import { BrandIdentity } from "../../ui/brand.js";
import { LegalLinks } from "../../ui/legal-links.js";
import "./authentication.css";

export function LoginForm({
    config,
    initialError,
    onAuthenticated,
    onRegistered,
    close,
}: {
    config: ApiOutput<"authConfig"> | undefined;
    initialError: string | null;
    onAuthenticated: (user: SessionUser) => void;
    onRegistered: (user: SessionUser) => void;
    close: () => void;
}) {
    const { run: mutateRequest } = useRequestMutation();
    const form = useRef<HTMLFormElement>(null);
    const joining = window.location.pathname
        .replace(/\/$/, "")
        .endsWith("/join");
    const registrationMode = config?.registrationMode ?? "closed";
    const registrationAvailable = config?.registrationAvailable ?? false;
    const passkeysAvailable =
        !!config?.passkeysAvailable && browserSupportsWebAuthn();
    const [registrationRequested, setRegistrationRequested] = useState(
        joining && registrationAvailable && !initialError,
    );
    const registering = registrationAvailable && registrationRequested;
    const [inviteCode, setInviteCode] = useState(() =>
        joining ? normalizeInviteCode(window.location.hash.slice(1)) : "",
    );
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState(initialError);
    const [pending, setPending] = useState<"password" | "passkey" | null>(null);
    const submitting = pending === "password";
    const usingPasskey = pending === "passkey";

    function authenticated(user: SessionUser, created = false) {
        if (joining) {
            window.history.replaceState(null, "", appUrl("/"));
        }
        if (created) {
            onRegistered(user);
        } else {
            onAuthenticated(user);
        }
    }

    async function attempt(
        method: "password" | "passkey",
        action: () => Promise<void>,
        cancelledMessage?: string,
    ) {
        setPending(method);
        setError(null);
        try {
            await action();
        } catch (caught) {
            setError(
                cancelledMessage &&
                    caught instanceof DOMException &&
                    caught.name === "NotAllowedError"
                    ? cancelledMessage
                    : errorMessage(caught),
            );
        } finally {
            setPending(null);
        }
    }

    const actionLabel = registering ? "Create account" : "Sign in";
    const progressLabel = registering ? "Creating account" : "Signing in";
    const ActionIcon = registering ? UserPlus : LogIn;

    return (
        <>
            <div className="account-topbar">
                <BrandIdentity />
                <button
                    className="icon-button"
                    type="button"
                    onClick={close}
                    aria-label="Close sign in"
                >
                    <X aria-hidden="true" size={18} />
                </button>
            </div>
            <div className="login-heading">
                <h2 id="auth-heading">{actionLabel}</h2>
                {registering ? (
                    <p>
                        {registrationMode === "invite"
                            ? "Create your account with an invite."
                            : "Create the account that will own this reading queue."}
                    </p>
                ) : null}
            </div>
            <form
                ref={form}
                className="form-stack"
                onSubmit={(event: FormEvent) => {
                    event.preventDefault();
                    void attempt("password", async () =>
                        authenticated(
                            !registering
                                ? await mutateRequest(() =>
                                      api.login(username, password),
                                  )
                                : await mutateRequest(() =>
                                      api.register(
                                          username,
                                          password,
                                          inviteCode,
                                      ),
                                  ),
                            registering,
                        ),
                    );
                }}
            >
                {registering && registrationMode === "invite" ? (
                    <label className="form-field" htmlFor="auth-invite">
                        <span>Invite code</span>
                        <input
                            id="auth-invite"
                            name="inviteCode"
                            type="text"
                            autoComplete="off"
                            autoCapitalize="characters"
                            spellCheck={false}
                            required
                            maxLength={INVITE_CODE_INPUT_MAX_LENGTH}
                            pattern={INVITE_CODE_PATTERN_SOURCE}
                            placeholder="K7M9XR"
                            value={inviteCode}
                            onChange={(event) =>
                                setInviteCode(
                                    normalizeInviteCode(event.target.value),
                                )
                            }
                        />
                    </label>
                ) : null}
                {!registering && passkeysAvailable ? (
                    <button
                        className="primary-button login-button"
                        type="button"
                        disabled={submitting || usingPasskey}
                        onClick={() =>
                            void attempt(
                                "passkey",
                                async () => {
                                    const { ceremonyId, options } =
                                        await mutateRequest(() =>
                                            api.passkeyAuthenticationOptions(),
                                        );
                                    const response = await startAuthentication({
                                        optionsJSON: options,
                                    });
                                    authenticated(
                                        await mutateRequest(() =>
                                            api.passkeyLogin(
                                                ceremonyId,
                                                response,
                                            ),
                                        ),
                                    );
                                },
                                "Passkey sign-in was cancelled or timed out.",
                            )
                        }
                    >
                        {usingPasskey ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={16}
                            />
                        ) : (
                            <KeyRound aria-hidden="true" size={16} />
                        )}
                        {usingPasskey
                            ? "Waiting for passkey"
                            : "Sign in with a passkey"}
                    </button>
                ) : null}
                {!registering && passkeysAvailable ? (
                    <div className="auth-divider">
                        <span>or</span>
                    </div>
                ) : null}
                <label className="form-field" htmlFor="auth-username">
                    <span>Username</span>
                    <input
                        id="auth-username"
                        name="username"
                        type="text"
                        autoComplete="username"
                        autoCapitalize="none"
                        spellCheck={false}
                        required
                        minLength={
                            registering ? USERNAME_MIN_LENGTH : undefined
                        }
                        maxLength={registering ? USERNAME_MAX_LENGTH : 80}
                        pattern={
                            registering ? USERNAME_PATTERN_SOURCE : undefined
                        }
                        value={username}
                        onChange={(event) => setUsername(event.target.value)}
                    />
                </label>
                {registering && passkeysAvailable ? (
                    <button
                        className="primary-button login-button"
                        type="button"
                        disabled={
                            submitting ||
                            usingPasskey ||
                            username.trim().length < USERNAME_MIN_LENGTH ||
                            (registrationMode === "invite" &&
                                inviteCode.length !== INVITE_CODE_LENGTH)
                        }
                        onClick={() =>
                            void attempt(
                                "passkey",
                                async () => {
                                    const { registrationId, options } =
                                        await mutateRequest(() =>
                                            api.passkeySignupOptions(
                                                username,
                                                inviteCode,
                                            ),
                                        );
                                    const response = await startRegistration({
                                        optionsJSON: options,
                                    });
                                    authenticated(
                                        await mutateRequest(() =>
                                            api.completePasskeySignup(
                                                registrationId,
                                                response,
                                            ),
                                        ),
                                        true,
                                    );
                                },
                                "Passkey creation was cancelled or timed out.",
                            )
                        }
                    >
                        {usingPasskey ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={16}
                            />
                        ) : (
                            <KeyRound aria-hidden="true" size={16} />
                        )}
                        {usingPasskey
                            ? "Creating passkey"
                            : "Create account with a passkey"}
                    </button>
                ) : null}
                {registering && passkeysAvailable ? (
                    <div className="auth-divider">
                        <span>or</span>
                    </div>
                ) : null}
                <label className="form-field" htmlFor="auth-password">
                    <span>Password</span>
                    <input
                        id="auth-password"
                        name="password"
                        type="password"
                        autoComplete={
                            registering ? "new-password" : "current-password"
                        }
                        required
                        minLength={registering ? 15 : undefined}
                        maxLength={128}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                    />
                </label>
                {error ? (
                    <div className="form-error" role="alert">
                        {error}
                    </div>
                ) : null}
                <button
                    className={
                        passkeysAvailable
                            ? "secondary-button login-button"
                            : "primary-button login-button"
                    }
                    type="submit"
                    disabled={submitting || usingPasskey}
                >
                    {submitting ? (
                        <LoaderCircle
                            className="spin"
                            aria-hidden="true"
                            size={16}
                        />
                    ) : (
                        <ActionIcon aria-hidden="true" size={16} />
                    )}
                    {submitting ? progressLabel : actionLabel}
                </button>
            </form>
            {registrationAvailable ? (
                <div className="auth-switch">
                    <span>
                        {registering
                            ? "Already have an account?"
                            : "Need an account?"}
                    </span>
                    <button
                        type="button"
                        onClick={() => {
                            setRegistrationRequested(!registering);
                            setError(null);
                            setPassword("");
                            window.requestAnimationFrame(() =>
                                form.current
                                    ?.querySelector<HTMLInputElement>("input")
                                    ?.focus(),
                            );
                        }}
                        disabled={submitting || usingPasskey}
                    >
                        {registering
                            ? "Sign in"
                            : registrationMode === "invite"
                              ? "Create account with invite"
                              : "Create account"}
                    </button>
                </div>
            ) : (
                <p className="registration-closed">
                    Account creation is closed on this server.
                </p>
            )}
            <LegalLinks />
        </>
    );
}
