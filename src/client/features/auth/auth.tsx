import {
    browserSupportsWebAuthn,
    startAuthentication,
    startRegistration,
} from "@simplewebauthn/browser";
import { useMutation } from "@tanstack/react-query";
import { KeyRound, LoaderCircle, LogIn, UserPlus, X } from "lucide-react";
import { useRef, useState } from "react";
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
    const { mutate, isPending, variables } = useMutation({
        async mutationFn(method: "password" | "passkey") {
            if (method === "password") {
                return registering
                    ? api.register(username, password, inviteCode)
                    : api.login(username, password);
            }
            if (registering) {
                const { registrationId, options } =
                    await api.passkeySignupOptions(username, inviteCode);
                const response = await startRegistration({
                    optionsJSON: options,
                });
                return api.completePasskeySignup(registrationId, response);
            }
            const { ceremonyId, options } =
                await api.passkeyAuthenticationOptions();
            const response = await startAuthentication({
                optionsJSON: options,
            });
            return api.passkeyLogin(ceremonyId, response);
        },
        onMutate: () => setError(null),
        onSuccess(user) {
            if (joining) {
                window.history.replaceState(null, "", appUrl("/"));
            }
            if (registering) {
                onRegistered(user);
            } else {
                onAuthenticated(user);
            }
        },
        onError(caught, method) {
            if (
                method === "passkey" &&
                caught instanceof DOMException &&
                caught.name === "NotAllowedError"
            ) {
                setError(
                    registering
                        ? "Passkey creation was cancelled or timed out."
                        : "Passkey sign-in was cancelled or timed out.",
                );
            } else {
                setError(errorMessage(caught));
            }
        },
    });
    const usingPasskey = isPending && variables === "passkey";
    const submitting = isPending && variables === "password";
    const needsDetails =
        registering &&
        (username.trim().length < USERNAME_MIN_LENGTH ||
            (registrationMode === "invite" &&
                inviteCode.length !== INVITE_CODE_LENGTH));
    const actionLabel = registering ? "Create account" : "Sign in";
    const progressLabel = registering ? "Creating account" : "Signing in";
    const ActionIcon = registering ? UserPlus : LogIn;
    const spinner = (
        <LoaderCircle className="spin" aria-hidden="true" size={16} />
    );
    const passkey = passkeysAvailable && (
        <>
            <button
                className="primary-button login-button"
                type="button"
                disabled={isPending || needsDetails}
                onClick={() => mutate("passkey")}
            >
                {usingPasskey ? (
                    spinner
                ) : (
                    <KeyRound aria-hidden="true" size={16} />
                )}
                {usingPasskey
                    ? registering
                        ? "Creating passkey"
                        : "Waiting for passkey"
                    : `${actionLabel} with a passkey`}
            </button>
            <div className="auth-divider">
                <span>or</span>
            </div>
        </>
    );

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
                onSubmit={(event) => {
                    event.preventDefault();
                    mutate("password");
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
                {!registering && passkey}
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
                {registering && passkey}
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
                    disabled={isPending}
                >
                    {submitting ? (
                        spinner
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
                        disabled={isPending}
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
