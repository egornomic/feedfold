import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useState } from "react";
import type { SessionUser } from "../../shared/types.js";
import { AUTH_REQUIRED_EVENT, appUrl, errorMessage } from "../api/api.js";
import { authConfigQuery } from "../api/query.js";
import { LoginForm } from "../features/auth/auth.js";
import {
    finishOnboarding,
    saveOnboardingSource,
} from "../features/onboarding/onboarding-state.js";
import { BrandIdentity } from "../ui/brand.js";
import { Modal, useDialog } from "../ui/dialog.js";
import { screenQuery } from "../ui/loading.js";
import type { AnimationOrigin } from "../ui/motion.js";

import "./account-dialog.css";

export default function AccountDialog({
    onAuthenticated,
    onDismiss,
    onReady,
    initialOnboardingUser,
    origin,
}: {
    onAuthenticated: (user: SessionUser) => void;
    onDismiss: () => void;
    onReady: (stage: "login" | "onboarding") => void;
    initialOnboardingUser?: SessionUser | undefined;
    origin?: AnimationOrigin | undefined;
}) {
    const [setupUser, setSetupUser] = useState(initialOnboardingUser);
    const [expired, setExpired] = useState(false);
    const config = useQuery({ ...authConfigQuery, enabled: !setupUser });
    const setup = useQuery({
        ...screenQuery(
            "onboarding",
            () => import("../features/onboarding/onboarding.js"),
        ),
        enabled: !!setupUser,
        throwOnError: true,
    });
    const Onboarding = setup.data?.default;
    const ready = setupUser ? !!Onboarding : !config.isPending;
    const dialog = useDialog(
        () => {
            if (setupUser) {
                finishOnboarding(setupUser.id);
                window.history.replaceState(null, "", appUrl("/"));
                onAuthenticated(setupUser);
            } else {
                onDismiss();
            }
        },
        {
            autoOpen: ready,
            openRequest: origin,
        },
    );

    useEffect(() => {
        const requireAuthentication = () => {
            setExpired(true);
            setSetupUser(undefined);
        };
        window.addEventListener(AUTH_REQUIRED_EVENT, requireAuthentication);
        return () =>
            window.removeEventListener(
                AUTH_REQUIRED_EVENT,
                requireAuthentication,
            );
    }, []);

    useLayoutEffect(() => {
        if (ready) {
            onReady(setupUser ? "onboarding" : "login");
        }
    }, [ready, setupUser, onReady]);

    return (
        <Modal
            dialog={dialog}
            origin={origin}
            outsideDismiss
            dismissible={!setupUser}
            className={
                setupUser && Onboarding
                    ? "account-dialog onboarding-dialog"
                    : "account-dialog"
            }
            aria-labelledby="auth-heading"
        >
            <section className="account-panel" aria-labelledby="auth-heading">
                {!ready ? (
                    <div
                        id="auth-heading"
                        role="status"
                        aria-label="Opening feedfold"
                    >
                        <BrandIdentity decorative loading />
                    </div>
                ) : setupUser && Onboarding ? (
                    <Onboarding user={setupUser} onFinish={dialog.close} />
                ) : (
                    <LoginForm
                        config={config.data}
                        initialError={
                            expired
                                ? "Your session has ended. Sign in to continue."
                                : config.error
                                  ? errorMessage(config.error)
                                  : null
                        }
                        close={dialog.close}
                        onAuthenticated={onAuthenticated}
                        onRegistered={(user) => {
                            saveOnboardingSource(user.id, "rss");
                            setSetupUser(user);
                        }}
                    />
                )}
            </section>
        </Modal>
    );
}
