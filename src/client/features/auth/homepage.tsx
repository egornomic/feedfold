import { LoaderCircle } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { SessionUser } from "../../../shared/types";
import { appUrl } from "../../api/api";
import { BrandIdentity } from "../../ui/brand";
import {
    type AnimationOrigin,
    interactionMotionIsInstant,
    triggerCenter,
} from "../../ui/motion";
import { AuthLegalLinks, LoginDialog } from "./auth";
import "./homepage.css";

const points = [
    "add rss feeds and x posts, sync youtube subscriptions",
    "filter out shorts and other noise",
    "read a feed you can finish",
];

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

    const signInRef = useRef<HTMLButtonElement>(null);
    useLayoutEffect(() => {
        if (!loginOpen && interactionMotionIsInstant()) {
            signInRef.current?.focus();
        }
    }, [loginOpen]);

    return (
        <>
            <div className="homepage">
                <main className="homepage-content">
                    <header className="homepage-header">
                        <h1>
                            <BrandIdentity />
                        </h1>
                        <button
                            ref={signInRef}
                            className="homepage-sign-in"
                            type="button"
                            aria-haspopup="dialog"
                            aria-busy={loginPending}
                            disabled={loginPending}
                            onClick={(event) => {
                                event.currentTarget.focus({
                                    preventScroll: true,
                                });
                                setLoginOrigin(
                                    triggerCenter(event.currentTarget),
                                );
                                setLoginPending(!loginOpen);
                                setLoginOpen(true);
                            }}
                        >
                            {loginPending ? (
                                <LoaderCircle
                                    className="spin"
                                    size={14}
                                    aria-hidden="true"
                                />
                            ) : null}
                            Sign in
                        </button>
                    </header>
                    <ul
                        className="homepage-points"
                        aria-label="What feedfold does"
                    >
                        {points.map((point) => (
                            <li key={point}>
                                <svg
                                    className="homepage-cube"
                                    viewBox="0 0 18 18"
                                    aria-hidden="true"
                                >
                                    <rect width="18" height="18" rx="4" />
                                </svg>
                                <span>{point}</span>
                            </li>
                        ))}
                    </ul>
                </main>
                <footer className="homepage-footer">
                    <AuthLegalLinks />
                </footer>
            </div>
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
