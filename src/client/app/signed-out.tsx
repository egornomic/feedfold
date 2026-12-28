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
    const [request, setRequest] = useState<"direct" | AnimationOrigin | null>(
        () =>
            onboardingUser ||
            window.location.pathname.replace(/\/$/, "") !== appUrl("")
                ? "direct"
                : null,
    );
    const [pending, setPending] = useState(!!request);
    const client = useQueryClient();
    const dialog = useQuery({
        ...screenQuery("account", () => {
            if (!onboardingUser) {
                void client.prefetchQuery(authConfigQuery);
            }
            return import("./account-dialog");
        }),
        enabled: !!request,
        throwOnError: true,
    });
    const AccountDialog = dialog.data?.default;
    const onReady = useCallback((stage: "login" | "onboarding") => {
        setPending(false);
        if (stage === "onboarding") {
            setRequest("direct");
        }
    }, []);
    return (
        <>
            {request !== "direct" ? (
                <Homepage
                    blocked={!!request}
                    pending={pending}
                    onSignIn={(origin) => {
                        setPending(!request);
                        setRequest(origin);
                    }}
                />
            ) : pending ? (
                <SessionLoading />
            ) : null}
            {request && AccountDialog && (
                <AccountDialog
                    origin={request === "direct" ? undefined : request}
                    onAuthenticated={onAuthenticated}
                    initialOnboardingUser={onboardingUser}
                    onDismiss={() => setRequest(null)}
                    onReady={onReady}
                />
            )}
        </>
    );
}
