import {
    ArrowRight,
    ListFilter,
    LoaderCircle,
    Rss,
    SquarePlay,
} from "lucide-react";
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
                    <BrandIdentity />
                    <h1>A feed you can finish.</h1>
                    <ul aria-label="What feedfold does">
                        <li>
                            <Rss size={18} aria-hidden="true" />
                            Follow websites, RSS feeds, and X posts.
                        </li>
                        <li>
                            <SquarePlay size={18} aria-hidden="true" />
                            Sync your YouTube subscriptions.
                        </li>
                        <li>
                            <ListFilter size={18} aria-hidden="true" />
                            Filter out Shorts and topics you skip.
                        </li>
                    </ul>
                    <button
                        ref={signInRef}
                        className="primary-button homepage-sign-in"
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
                            <ArrowRight size={18} aria-hidden="true" />
                        )}
                    </button>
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
