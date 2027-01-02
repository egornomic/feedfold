import { useMutation } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, KeyRound, LoaderCircle } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import {
    type AuthConfig,
    INVITE_CODE_INPUT_MAX_LENGTH,
    INVITE_CODE_LENGTH,
    INVITE_CODE_PATTERN_SOURCE,
    isValidUsername,
    LOGIN_USERNAME_MAX_LENGTH,
    normalizeInviteCode,
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
    type SessionUser,
    USERNAME_MAX_LENGTH,
    USERNAME_MIN_LENGTH,
    USERNAME_REQUIREMENTS,
} from "../../../shared/auth.js";
import { api } from "../../api/api.js";
import { errorMessage } from "../../api/api-contract.js";
import { LegalLinks } from "../../ui/legal-links.js";
import { interactionMotionIsInstant } from "../../ui/motion";
import { AccountBrand } from "../landing/entry-motion";
import "./authentication.css";

export function LoginForm({
    joining,
    config,
    initialError,
    onAuthenticated,
    close,
    switchMode,
}: {
    joining: boolean;
    config: AuthConfig | undefined;
    initialError: string | null;
    onAuthenticated: (
        user: SessionUser,
        registered: boolean,
        keyboard: boolean,
    ) => Promise<void>;
    close: () => void;
    switchMode: () => void;
}) {
    const form = useRef<HTMLFormElement>(null);
    const usernameField = useRef<HTMLInputElement>(null);
    const inviteField = useRef<HTMLInputElement>(null);
    const registrationMode = config?.registrationMode ?? "closed";
    const registrationAvailable = config?.registrationAvailable ?? false;
    const passkeysAvailable = config?.passkeysAvailable;
    const registering = registrationAvailable && joining;
    const heading = useRef<HTMLHeadingElement>(null);
    useLayoutEffect(() => {
        if (interactionMotionIsInstant()) {
            const first = registering ? "input" : "button:enabled, input";
            form.current?.querySelector<HTMLElement>(first)?.focus();
        } else {
            heading.current?.focus({ preventScroll: true });
        }
    }, [registering]);
    const [inviteCode, setInviteCode] = useState(() =>
        joining ? normalizeInviteCode(window.location.hash.slice(1)) : "",
    );
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState(initialError);
    useLayoutEffect(() => {
        usernameField.current?.setCustomValidity(
            registering && username && !isValidUsername(username)
                ? USERNAME_REQUIREMENTS
                : "",
        );
        const invite = inviteField.current;
        invite?.setCustomValidity(
            inviteCode && invite.validity.patternMismatch
                ? `Enter the ${INVITE_CODE_LENGTH} letters or digits from your invite. Codes do not use I, L, O or U.`
                : "",
        );
    }, [registering, username, inviteCode]);
    const { mutate, isPending, variables } = useMutation({
        async mutationFn(method: "password" | "passkey") {
            if (method === "password") {
                return registering
                    ? api.register(username, password, inviteCode)
                    : api.login(username, password);
            }
            return registering
                ? api.registerWithPasskey(username, inviteCode)
                : api.loginWithPasskey();
        },
        onMutate() {
            setError(null);
            return { keyboard: interactionMotionIsInstant() };
        },
        onSuccess: (user, _method, { keyboard }) =>
            onAuthenticated(user, registering, keyboard),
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
    const spinner = (
        <LoaderCircle className="spin" aria-hidden="true" size={16} />
    );
    const passkey = passkeysAvailable && (
        <>
            <button
                className="primary-button login-button"
                type="button"
                disabled={isPending || needsDetails}
                onClick={() => {
                    if (
                        registering &&
                        (!usernameField.current?.reportValidity() ||
                            inviteField.current?.reportValidity() === false)
                    ) {
                        return;
                    }
                    mutate("passkey");
                }}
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
        <div className="auth-panel">
            <div className="account-topbar">
                <AccountBrand />
                <button
                    className="auth-back"
                    type="button"
                    onClick={close}
                    aria-label="Back to landing page"
                >
                    <ArrowLeft aria-hidden="true" size={16} /> Back
                </button>
            </div>
            <h1 id="auth-heading" ref={heading} tabIndex={-1}>
                {registering ? (
                    <>
                        Create <em>account</em>
                    </>
                ) : (
                    <>
                        Sign <em>in</em>
                    </>
                )}
            </h1>
            <form
                ref={form}
                className="form-stack"
                onSubmit={(event) => {
                    event.preventDefault();
                    mutate("password");
                }}
            >
                <div className="auth-identity">
                    <label className="form-field" htmlFor="auth-username">
                        <span>Username</span>
                        <input
                            ref={usernameField}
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
                            maxLength={
                                registering
                                    ? USERNAME_MAX_LENGTH
                                    : LOGIN_USERNAME_MAX_LENGTH
                            }
                            value={username}
                            onChange={(event) =>
                                setUsername(event.target.value)
                            }
                        />
                    </label>
                    {registering && registrationMode === "invite" ? (
                        <label className="form-field" htmlFor="auth-invite">
                            <span>Invite code</span>
                            <input
                                ref={inviteField}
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
                </div>
                {passkey}
                <label className="form-field" htmlFor="auth-password">
                    <span>
                        <span id="password-label">Password</span>
                        {registering && (
                            <small id="password-hint">
                                {PASSWORD_MIN_LENGTH} characters minimum
                            </small>
                        )}
                    </span>
                    <input
                        id="auth-password"
                        name="password"
                        type="password"
                        aria-labelledby="password-label"
                        aria-describedby={
                            registering ? "password-hint" : undefined
                        }
                        autoComplete={
                            registering ? "new-password" : "current-password"
                        }
                        required
                        minLength={
                            registering ? PASSWORD_MIN_LENGTH : undefined
                        }
                        maxLength={PASSWORD_MAX_LENGTH}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                    />
                </label>
                <button
                    className={
                        passkeysAvailable
                            ? "secondary-button login-button"
                            : "primary-button login-button"
                    }
                    type="submit"
                    disabled={isPending}
                >
                    {submitting ? progressLabel : actionLabel}
                    {submitting ? (
                        spinner
                    ) : (
                        <ArrowRight aria-hidden="true" size={20} />
                    )}
                </button>
            </form>
            {registrationAvailable ? (
                <button
                    className="auth-switch"
                    type="button"
                    onClick={() => {
                        switchMode();
                        setError(null);
                        setPassword("");
                    }}
                    disabled={isPending}
                >
                    {registering
                        ? "Sign in"
                        : registrationMode === "invite"
                          ? "Create account with invite"
                          : "Create account"}
                </button>
            ) : (
                <p className="registration-closed">
                    Account creation is closed on this server.
                </p>
            )}
            <LegalLinks />
            {error && (
                <div className="form-error" role="alert">
                    {error}
                </div>
            )}
        </div>
    );
}
