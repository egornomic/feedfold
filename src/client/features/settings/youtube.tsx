import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { youtubeConnectionResult } from "../../../shared/youtube-sync";
import { appUrl } from "../../platform/app-url";
import { ConnectYouTube } from "../youtube/connect";
import { useYouTube } from "../youtube/use-youtube";
import { SettingsSection } from "./fields";

export function YouTubeSettings() {
    const { status: query, connect, disconnect } = useYouTube();
    const status = query.data;
    const [notice, setNotice] = useState("");
    const [confirmDisconnect, setConfirmDisconnect] = useState(false);
    const removal = useMutation({
        mutationFn: disconnect,
        onSettled: async (_, error, removeFeeds) => {
            await query.refetch();
            if (!error) {
                setConfirmDisconnect(false);
                setNotice(
                    removeFeeds
                        ? "YouTube disconnected. Imported channels removed. You can still read your saved articles."
                        : "YouTube disconnected. Imported channels and their reading history were kept.",
                );
            }
        },
    });
    const busy = removal.isPending || (!status && query.isFetching);
    const error =
        removal.error?.message ?? query.error?.message ?? status?.error;

    useEffect(() => {
        if (!query.isEnabled) {
            return;
        }
        const url = new URL(window.location.href);
        const result = youtubeConnectionResult(url.search);
        if (!result) {
            return;
        }
        setNotice(
            result === "connected"
                ? "YouTube connected and subscriptions synced."
                : result === "cancelled"
                  ? "YouTube connection cancelled. Your feeds have not changed."
                  : "YouTube could not finish connecting. Check the connection status below and try again.",
        );
        url.searchParams.delete("youtube");
        window.history.replaceState(window.history.state, "", url);
    }, [query.isEnabled]);

    function showConfirmation(show: boolean) {
        removal.reset();
        setNotice("");
        setConfirmDisconnect(show);
    }

    if (!query.isEnabled || status?.available === false) {
        return null;
    }
    const lastSync = status?.lastSyncAt
        ? ` · Last synced ${new Date(status.lastSyncAt).toLocaleString()}`
        : " · Waiting for the first sync";

    return (
        <SettingsSection
            title="YouTube"
            description="Sync your subscribed channels daily."
            busy={busy}
        >
            <div className="setting-row">
                <div>
                    <strong>
                        {status?.connected
                            ? status.channelTitle
                            : "Subscriptions"}
                    </strong>
                    <p>
                        {status?.connected
                            ? `${status.feedCount} synced ${
                                  status.feedCount === 1 ? "feed" : "feeds"
                              }${lastSync}`
                            : "Read-only access. Feedfold cannot change your YouTube account."}
                    </p>
                </div>
                <div className="settings-actions">
                    {!status ? (
                        <span role="status">
                            {error ? (
                                <button
                                    className="secondary-button"
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                        setNotice("");
                                        void query.refetch();
                                    }}
                                >
                                    Retry connection status
                                </button>
                            ) : (
                                "Loading connection…"
                            )}
                        </span>
                    ) : status.connected ? (
                        <button
                            className="secondary-button"
                            type="button"
                            disabled={busy}
                            onClick={() => showConfirmation(true)}
                        >
                            Disconnect
                        </button>
                    ) : (
                        <ConnectYouTube onConnect={connect} disabled={busy} />
                    )}
                </div>
            </div>
            <div className="youtube-details">
                {status?.connected && (
                    <p>
                        If you unsubscribe on YouTube, Feedfold removes the
                        channel’s feed at the next sync. You keep your saved
                        articles.
                    </p>
                )}
                <a href={appUrl("/privacy")} target="_blank" rel="noreferrer">
                    Privacy policy
                </a>
                {status?.connected && (
                    <a
                        href="https://myaccount.google.com/connections"
                        target="_blank"
                        rel="noreferrer"
                    >
                        Manage Google access
                    </a>
                )}
            </div>
            {confirmDisconnect ? (
                <div className="setting-row youtube-disconnect">
                    <div>
                        <strong>Remove imported channels too?</strong>
                        <p>
                            Disconnecting stops subscription syncing and revokes
                            Google access. You keep your saved articles even if
                            you remove the imported channels. Your subscriptions
                            on YouTube will not change.
                        </p>
                    </div>
                    <div className="settings-actions">
                        <button
                            className="secondary-button"
                            type="button"
                            disabled={busy}
                            onClick={() => showConfirmation(false)}
                        >
                            Cancel
                        </button>
                        <button
                            className="secondary-button"
                            type="button"
                            disabled={busy}
                            onClick={() => removal.mutate(false)}
                        >
                            Disconnect and keep channels
                        </button>
                        <button
                            className="danger-button"
                            type="button"
                            disabled={busy}
                            onClick={() => removal.mutate(true)}
                        >
                            Disconnect and remove channels
                        </button>
                    </div>
                </div>
            ) : null}
            {error ? (
                <div className="setting-row" role="alert">
                    <p>{error}</p>
                </div>
            ) : null}
            {notice ? (
                <div className="setting-row" role="status">
                    <p>{notice}</p>
                </div>
            ) : null}
        </SettingsSection>
    );
}
