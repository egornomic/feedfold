import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import type { SessionUser } from "../../shared/types";
import { AUTH_REQUIRED_EVENT, appUrl, errorMessage } from "../api/api";
import { authConfigQuery } from "../api/query";
import { enterReader } from "../features/landing/entry-motion";
import { Homepage } from "../features/landing/homepage";
import {
    finishOnboarding,
    onboardingSource,
    saveOnboardingSource,
} from "../features/onboarding/onboarding-state";
import { screenQuery } from "../ui/loading";

const onboardingScreen = screenQuery(
    "onboarding",
    () => import("../features/onboarding/onboarding"),
);

function entryScreen(): "cover" | "join" | "login" {
    const path = window.location.pathname.replace(/\/$/, "");
    if (path === appUrl("")) {
        return "cover";
    }
    return path === appUrl("/join") ? "join" : "login";
}

export function Entry({
    onAuthenticated,
    onboardingUser,
}: {
    onAuthenticated: (user: SessionUser) => void;
    onboardingUser?: SessionUser | undefined;
}) {
    const client = useQueryClient();
    // Only a live click keeps the cover in place while sign-in loads. A
    // reload restores browser history but should open the requested page.
    const [screen, setScreen] = useState<
        ReturnType<typeof entryScreen> | "cover-login"
    >(entryScreen);
    const [setupUser, setSetupUser] = useState(onboardingUser);
    const [youtubeResult] = useState(() =>
        new URLSearchParams(window.location.search).get("youtube"),
    );
    const [expired, setExpired] = useState(false);
    const authenticating = !setupUser && screen !== "cover";
    const config = useQuery({ ...authConfigQuery, enabled: authenticating });
    const auth = useQuery({
        ...screenQuery("account", () => import("../features/auth/auth")),
        enabled: authenticating,
        throwOnError: true,
    });
    const setup = useQuery({
        ...onboardingScreen,
        enabled: !!setupUser,
        throwOnError: true,
    });

    useLayoutEffect(() => {
        if (setupUser) {
            window.history.replaceState(null, "", appUrl("/onboarding"));
        }
    }, [setupUser]);

    useEffect(() => {
        function restore() {
            if (setupUser) {
                window.history.replaceState(null, "", appUrl("/onboarding"));
            } else {
                setScreen(entryScreen());
            }
        }
        function requireAuthentication() {
            window.history.replaceState(null, "", appUrl("/login"));
            setExpired(true);
            setSetupUser(undefined);
            setScreen("login");
        }
        window.addEventListener("popstate", restore);
        window.addEventListener(AUTH_REQUIRED_EVENT, requireAuthentication);
        return () => {
            window.removeEventListener("popstate", restore);
            window.removeEventListener(
                AUTH_REQUIRED_EVENT,
                requireAuthentication,
            );
        };
    }, [setupUser]);

    function close() {
        setExpired(false);
        if (window.history.state?.fromCover) {
            window.history.back();
        } else {
            window.history.replaceState(null, "", appUrl("/"));
            setScreen("cover");
        }
    }

    const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
        if (authenticating && event.key === "Escape" && !event.isComposing) {
            close();
        }
    });
    useEffect(() => {
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, []);

    function switchMode() {
        const joining = screen !== "join";
        // Keep the original destination when switching modes from a reader link.
        const { pathname, search } = window.location;
        const state = window.history.state;
        const login =
            state?.loginPath ??
            (joining ? pathname + search : appUrl("/login"));
        window.history.replaceState(
            { ...state, loginPath: login },
            "",
            joining ? appUrl("/join") : login,
        );
        setScreen(joining ? "join" : "login");
    }

    async function enter(
        user: SessionUser,
        registered: boolean,
        keyboard: boolean,
    ) {
        if (registered) {
            saveOnboardingSource(user.id, "rss");
        } else if (!onboardingSource(user.id)) {
            await enterReader(() => onAuthenticated(user), keyboard);
            return;
        }
        // Keep the submitted form in place until the first setup screen is ready.
        await client.prefetchQuery(onboardingScreen);
        setSetupUser(user);
    }

    const LoginForm = auth.data?.LoginForm;
    const Onboarding = setup.data?.default;
    const pending = authenticating && (!LoginForm || config.isPending);
    const stage =
        screen === "cover-login" ? (pending ? "cover" : "login") : screen;
    return (
        <Homepage
            pending={pending}
            stage={setupUser ? "onboarding" : stage}
            onSignIn={() => {
                window.history.pushState(
                    { fromCover: true },
                    "",
                    appUrl("/login"),
                );
                setScreen("cover-login");
            }}
        >
            {setupUser && Onboarding ? (
                <Onboarding
                    user={setupUser}
                    youtubeResult={youtubeResult}
                    onFinish={() => {
                        void enterReader(() => {
                            finishOnboarding(setupUser.id);
                            window.history.replaceState(null, "", appUrl("/"));
                            onAuthenticated(setupUser);
                        });
                    }}
                />
            ) : authenticating && LoginForm && !config.isPending ? (
                <LoginForm
                    joining={screen === "join"}
                    config={config.data}
                    initialError={
                        expired
                            ? "Your session has ended. Sign in to continue."
                            : config.error
                              ? errorMessage(config.error)
                              : null
                    }
                    close={close}
                    switchMode={switchMode}
                    onAuthenticated={enter}
                />
            ) : null}
        </Homepage>
    );
}
