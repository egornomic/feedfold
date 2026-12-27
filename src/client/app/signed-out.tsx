import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import type { SessionUser } from "../../shared/types";
import { appUrl } from "../api/api-contract";
import { authConfigQuery } from "../api/query";
import { Homepage } from "../features/landing/homepage";
import { screenQuery } from "../ui/loading";
import type { AnimationOrigin } from "../ui/motion";
import { SessionLoading } from "../ui/startup";

export function SignedOut({
    onAuthenticated,
    onboardingUser,
}: {
    onAuthenticated: (user: SessionUser) => void;
    onboardingUser?: SessionUser | undefined;
}) {
    // Direct links and resumed setup open the dialog without downloading the cover.
    const [open, setOpen] = useState(
        () =>
            !!onboardingUser ||
            window.location.pathname.replace(/\/$/, "") !==
                appUrl("/").replace(/\/$/, ""),
    );
    const [pending, setPending] = useState(open);
    const [origin, setOrigin] = useState<AnimationOrigin>();

    const client = useQueryClient();
    const dialog = useQuery({
        ...screenQuery("account", () => {
            if (!onboardingUser) {
                void client.prefetchQuery(authConfigQuery);
            }
            return import("./account-dialog");
        }),
        enabled: open,
        throwOnError: true,
    });
    const AccountDialog = dialog.data?.default;
    const onReady = useCallback((stage: "login" | "onboarding") => {
        setPending(false);
        if (stage === "onboarding") {
            setOrigin(undefined);
        }
    }, []);
    return (
        <>
            {!open || origin ? (
                <Homepage
                    blocked={open}
                    pending={pending}
                    onSignIn={(center) => {
                        setOrigin(center);
                        setPending(!open);
                        setOpen(true);
                    }}
                />
            ) : pending ? (
                <SessionLoading />
            ) : null}
            {open && AccountDialog ? (
                <AccountDialog
                    origin={origin}
                    onAuthenticated={onAuthenticated}
                    initialOnboardingUser={onboardingUser}
                    onDismiss={() => {
                        setOpen(false);
                        setPending(false);
                    }}
                    onReady={onReady}
                />
            ) : null}
        </>
    );
}
