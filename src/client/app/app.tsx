import {
    type QueryClient,
    QueryClientProvider,
    queryOptions,
    useMutation,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { preconnect } from "react-dom";
import type { SessionUser } from "../../shared/types";
import { api } from "../api/api";
import type { readerApi } from "../api/api-client";
import {
    ApiError,
    AUTH_REQUIRED_EVENT,
    errorMessage,
} from "../api/api-contract";
import { forgetStartupAccount } from "../api/browser-api";
import { startupRoute } from "../features/navigation/route";
import { onboardingSource } from "../features/onboarding/onboarding-state";
import { readerPageQuery } from "../features/reader/reader-state";
import {
    articlePagesQuery,
    articleQuery,
    bootstrapQuery,
    createQueryClient,
    readerKeys,
    rulesQuery,
} from "../library/queries";
import { appUrl } from "../platform/app-url";
import { isDesktopApp } from "../platform/desktop";
import {
    restoreStartupAppearance,
    storedArticleFilter,
    storedReadingMode,
} from "../session/preferences";
import { screenQuery } from "../ui/loading";
import { SessionLoading, StartupError } from "../ui/startup";
import { Entry } from "./entry";

const readerBundle = screenQuery("reader", () => {
    preconnect("https://i.ytimg.com");
    return import("./app-shell");
});

function preloadReader(
    client: QueryClient,
    accountId: string,
    reader: ReturnType<typeof readerApi>,
) {
    const storage = window.localStorage;
    const mode = storedReadingMode(accountId, storage);
    const route = startupRoute(
        storedArticleFilter(accountId, storage, mode) ?? "unread",
    );
    void client.prefetchQuery({ ...bootstrapQuery(reader), retry: false });
    void client.prefetchQuery({ ...rulesQuery(reader), retry: false });
    if (route.kind === "reader") {
        const query = readerPageQuery(route, mode);
        void client.prefetchInfiniteQuery({
            ...articlePagesQuery(query, reader),
            retry: false,
        });
    } else if (route.kind === "article") {
        void client.prefetchQuery({
            ...articleQuery(route.articleId, reader),
            retry: false,
        });
    }
    void client.prefetchQuery(readerBundle);
}

const sessionQuery = queryOptions({
    queryKey: ["session"],
    queryFn: async ({ client }) => {
        const session = api.session();
        const startup = api.startupReader?.(session);
        // Desktop and demo data are local. Only the screen needs a head start.
        const local = isDesktopApp() || !api.startupReader;
        if (local) {
            void client.prefetchQuery(readerBundle);
        } else if (startup && !onboardingSource(startup.accountId)) {
            preloadReader(client, startup.accountId, startup.reader);
        }
        try {
            const user = await session;
            if (startup && user.id !== startup.accountId) {
                client.removeQueries({ queryKey: readerKeys.all });
            }
            if (
                !local &&
                user.id !== startup?.accountId &&
                !onboardingSource(user.id)
            ) {
                preloadReader(client, user.id, api);
            }
            return user;
        } catch (error) {
            client.removeQueries({ queryKey: readerKeys.all });
            if (error instanceof ApiError && error.status === 401) {
                return null;
            }
            throw error;
        }
    },
    // A disconnected browser can still report that it is online. Offer
    // Retry immediately when the session request cannot reach the server.
    retry: (failures, error) =>
        error instanceof ApiError && error.status >= 500 && failures < 3,
    retryOnMount: false,
    refetchOnReconnect: true,
    staleTime: Infinity,
});

// Start the session and reader requests before React mounts.
export function startSession() {
    const client = createQueryClient();
    if (document.head.querySelector('meta[name="feedfold-signed-out"]')) {
        forgetStartupAccount();
        client.setQueryData(sessionQuery.queryKey, null);
    } else {
        void client.prefetchQuery(sessionQuery);
    }
    return client;
}

export function App({ initialClient }: { initialClient?: QueryClient }) {
    const [client] = useState(initialClient ?? createQueryClient);
    return (
        <QueryClientProvider client={client}>
            <Session />
        </QueryClientProvider>
    );
}

function Session() {
    const client = useQueryClient();
    const [onboardingComplete, setOnboardingComplete] = useState(false);
    const session = useQuery(sessionQuery);
    const { mutateAsync: logout } = useMutation({
        mutationFn: api.logout,
        onSettled: () => signedOut(),
    });

    const clearSession = useCallback(() => {
        // Keep the observed session query so subscribers receive the signed-out value.
        client.removeQueries({
            predicate: (query) => query.queryKey[0] !== "session",
        });
        client.getMutationCache().clear();
        client.setQueryData(["session"], null);
        setOnboardingComplete(false);
    }, [client]);
    useEffect(() => {
        window.addEventListener(AUTH_REQUIRED_EVENT, clearSession);
        return () =>
            window.removeEventListener(AUTH_REQUIRED_EVENT, clearSession);
    }, [clearSession]);
    const signedOut = useCallback(() => {
        window.history.replaceState(null, "", appUrl("/"));
        clearSession();
    }, [clearSession]);

    const user = session.data;
    const needsSetup = user && !onboardingComplete && onboardingSource(user.id);
    const reader = useQuery({
        ...readerBundle,
        enabled: !!user && !needsSetup,
    });
    const opening =
        session.isPending || (!!user && !needsSetup && reader.isPending);
    useLayoutEffect(
        () => (opening ? restoreStartupAppearance() : undefined),
        [opening],
    );
    if (session.isPending) {
        return <SessionLoading checkingSession />;
    }
    if (session.error) {
        return (
            <StartupError
                message={
                    !navigator.onLine
                        ? "You are offline. Reconnect, then try again."
                        : session.error instanceof TypeError
                          ? "Cannot reach feedfold. Check your connection and try again."
                          : errorMessage(session.error)
                }
                retry={() => void session.refetch()}
            />
        );
    }
    if (!user || needsSetup) {
        return (
            <Entry
                onboardingUser={needsSetup ? user : undefined}
                onAuthenticated={(authenticated: SessionUser) => {
                    client.clear();
                    client.setQueryData(["session"], authenticated);
                    preloadReader(client, authenticated.id, api);
                    setOnboardingComplete(true);
                }}
            />
        );
    }
    if (reader.error) {
        throw reader.error;
    }
    if (reader.isPending) {
        return <SessionLoading />;
    }
    const AppShell = reader.data.default;
    return (
        <AppShell
            key={user.id}
            user={user}
            onLogout={async () => {
                await logout();
            }}
            onAccountDeleted={signedOut}
        />
    );
}
