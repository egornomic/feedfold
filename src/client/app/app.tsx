import {
    type QueryClient,
    QueryClientProvider,
    useMutation,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import type { SessionUser } from "../../shared/types";
import {
    ApiError,
    AUTH_REQUIRED_EVENT,
    api,
    appUrl,
    errorMessage,
} from "../api/api";
import {
    articlePagesQuery,
    articleQuery,
    bootstrapQuery,
    createQueryClient,
    readerKeys,
    rulesQuery,
} from "../api/query";
import { SessionLoading } from "../features/auth/auth";
import { Homepage } from "../features/auth/homepage";
import { onboardingSource } from "../features/auth/onboarding-state";
import {
    restoreStartupAppearance,
    storedArticleFilter,
    storedReadingMode,
} from "../features/reader/reader-preferences";
import { readerPageQuery } from "../features/reader/reader-state";
import { StartupError } from "../features/reader/reader-states";
import AppShell from "./app-shell";
import { startupRoute } from "./route";

export function App() {
    const [client] = useState(createQueryClient);
    return (
        <QueryClientProvider client={client}>
            <Session />
        </QueryClientProvider>
    );
}

function preloadReader(client: QueryClient, session: Promise<SessionUser>) {
    const startup = api.startupReader?.(session);
    if (!startup || onboardingSource(startup.accountId)) {
        return null;
    }
    const { reader, accountId } = startup;
    const mode = storedReadingMode(accountId, localStorage);
    const route = startupRoute(
        import.meta.env.BASE_URL,
        storedArticleFilter(accountId, localStorage, mode) ?? "unread",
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
    return accountId;
}

function Session() {
    const client = useQueryClient();
    const [onboardingComplete, setOnboardingComplete] = useState(false);
    const session = useQuery({
        queryKey: ["session"],
        queryFn: async () => {
            const session = api.session();
            const expected = preloadReader(client, session);
            try {
                const user = await session;
                if (expected && user.id !== expected) {
                    client.removeQueries({ queryKey: readerKeys.all });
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
        staleTime: Infinity,
    });
    const { mutateAsync: logout } = useMutation({
        mutationFn: api.logout,
        onSettled: () => signedOut(),
    });

    useLayoutEffect(
        () => (session.isPending ? restoreStartupAppearance() : undefined),
        [session.isPending],
    );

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

    if (session.isPending) {
        return <SessionLoading />;
    }
    if (session.error) {
        return (
            <StartupError
                message={
                    !navigator.onLine
                        ? "You are offline. Reconnect, then try again."
                        : errorMessage(session.error)
                }
                retry={() => void session.refetch()}
            />
        );
    }
    const user = session.data;
    const needsSetup = user && !onboardingComplete && onboardingSource(user.id);
    if (!user || needsSetup) {
        return (
            <Homepage
                onboardingUser={needsSetup ? user : undefined}
                onAuthenticated={(authenticated: SessionUser) => {
                    client.clear();
                    client.setQueryData(["session"], authenticated);
                    setOnboardingComplete(true);
                }}
            />
        );
    }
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
