import { useQuery } from "@tanstack/react-query";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { SessionUser } from "../../../shared/types";
import { appUrl } from "../../api/api";
import { BrandIdentity } from "../../ui/brand";
import {
    type AnimationOrigin,
    interactionMotionIsInstant,
    triggerCenter,
} from "../../ui/motion";
import { AuthLegalLinks, LoginDialog, SessionLoading } from "./auth";

// Sign-in still works if the illustration fails to download.
function SignInOnly({ children }: { children: ReactNode }) {
    return (
        <main className="auth-page">
            <div className="login-form">
                <BrandIdentity />
                {children}
                <AuthLegalLinks />
            </div>
        </main>
    );
}

export function Homepage({
    onAuthenticated,
    onboardingUser,
}: {
    onAuthenticated: (user: SessionUser) => void;
    onboardingUser?: SessionUser | undefined;
}) {
    const [loginOpen, setLoginOpen] = useState(
        () =>
            !!onboardingUser ||
            window.location.pathname.replace(/\/$/, "") !==
                appUrl("/").replace(/\/$/, ""),
    );
    const [loginPending, setLoginPending] = useState(loginOpen);
    const [loginOrigin, setLoginOrigin] = useState<AnimationOrigin>();

    // Keep the session loader on screen until the cover is ready. A direct
    // sign-in or onboarding link skips the illustration entirely.
    const showCover = !loginOpen || !!loginOrigin;
    const edition = useQuery({
        queryKey: ["rain-edition"],
        queryFn: () => import("./rain/rain-edition"),
        enabled: showCover,
        staleTime: Infinity,
        retry: false,
    });
    const Cover = edition.isError ? SignInOnly : edition.data?.default;

    const signInRef = useRef<HTMLButtonElement>(null);
    useLayoutEffect(() => {
        if (Cover && !loginOpen && interactionMotionIsInstant()) {
            signInRef.current?.focus();
        }
    }, [loginOpen, Cover]);

    return (
        <>
            {showCover && Cover ? (
                <Cover blocked={loginOpen}>
                    <button
                        ref={signInRef}
                        className={
                            edition.isError
                                ? "primary-button homepage-sign-in"
                                : "homepage-sign-in"
                        }
                        type="button"
                        aria-haspopup="dialog"
                        aria-busy={loginPending}
                        disabled={loginPending}
                        onClick={(event) => {
                            event.currentTarget.focus({
                                preventScroll: true,
                            });
                            setLoginOrigin(triggerCenter(event.currentTarget));
                            setLoginPending(!loginOpen);
                            setLoginOpen(true);
                        }}
                    >
                        Sign in
                        {loginPending ? (
                            <LoaderCircle
                                className="spin"
                                size={18}
                                aria-hidden="true"
                            />
                        ) : (
                            <ArrowRight size={20} aria-hidden="true" />
                        )}
                    </button>
                </Cover>
            ) : showCover || loginPending ? (
                <SessionLoading />
            ) : null}
            {loginOpen ? (
                <LoginDialog
                    origin={loginOrigin}
                    onAuthenticated={onAuthenticated}
                    initialOnboardingUser={onboardingUser}
                    onDismiss={() => {
                        setLoginOpen(false);
                        setLoginPending(false);
                    }}
                    onReady={() => setLoginPending(false)}
                />
            ) : null}
        </>
    );
}
