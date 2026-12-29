import { RefreshCw } from "lucide-react";
import { BrandIdentity, BrandLogo } from "./brand";
import { useDelayedPending } from "./loading";
import "./startup.css";

export function SessionLoading({
    checkingSession = false,
}: {
    checkingSession?: boolean;
}) {
    // A cached page must check the session before it knows which screen to show.
    const showProgress = useDelayedPending(!checkingSession, "session");
    return (
        <main className="startup-page" aria-busy="true">
            <div
                className="session-loading"
                data-pending={!showProgress || undefined}
                role="status"
                aria-label="Opening feedfold"
            >
                <BrandIdentity decorative loading />
            </div>
        </main>
    );
}

export function StartupError({
    message,
    retry,
}: {
    message: string;
    retry: () => void;
}) {
    return (
        <main className="startup-state">
            <BrandLogo className="startup-logo" />
            <h1>feedfold is unavailable</h1>
            <p>{message}</p>
            <button className="primary-button" type="button" onClick={retry}>
                <RefreshCw aria-hidden="true" size={16} />
                Try again
            </button>
        </main>
    );
}
