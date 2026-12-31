import { useMutation } from "@tanstack/react-query";
import { Link2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../../api/api-contract";
import { useYouTube } from "../../api/use-youtube";
import { appUrl } from "../../platform/app-url";
import { Modal, useDialog } from "../../ui/dialog";
import { SettingsSection } from "./shared";
import "./dialogs.css";

export function YouTubeSettings({ userId }: { userId: string }) {
    const { status: query, connect, disconnect } = useYouTube(userId);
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
                    `YouTube disconnected. Imported channels and their reading history were ${removeFeeds ? "removed" : "kept"}.`,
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
        const result = url.searchParams.get("youtube");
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
                        Unsubscribing on YouTube also removes that channel’s
                        feed, saved articles, and reading history from Feedfold.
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
                            Google access. Keep your imported channels, or
                            remove them along with saved articles and reading
                            history. Your subscriptions on YouTube will not
                            change.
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

export function ConnectYouTube({
    onConnect,
    secondary = false,
    disabled = false,
}: {
    onConnect: (filterShorts: boolean) => Promise<void>;
    secondary?: boolean;
    disabled?: boolean;
}) {
    const connect = useMutation({ mutationFn: onConnect });
    const connectDialog = useDialog(connect.reset, { autoOpen: false });
    const trigger = useRef<HTMLButtonElement>(null);
    const busy = connect.isPending;
    return (
        <>
            <button
                ref={trigger}
                className={secondary ? "secondary-button" : "primary-button"}
                type="button"
                aria-haspopup="dialog"
                disabled={disabled || busy}
                onClick={() => connectDialog.open()}
            >
                {secondary && <Link2 aria-hidden="true" size={16} />}
                Connect YouTube
            </button>
            <Modal
                dialog={connectDialog}
                finalFocus={trigger}
                className="management-dialog youtube-connect-dialog"
                aria-labelledby="youtube-connect-title"
                aria-describedby="youtube-connect-description"
                dismissible={!busy}
            >
                <header className="management-dialog-heading">
                    <h2 id="youtube-connect-title">
                        Hide Shorts from your feed?
                    </h2>
                    <button
                        className="icon-button"
                        type="button"
                        disabled={busy}
                        onClick={connectDialog.close}
                        aria-label="Cancel YouTube connection"
                    >
                        <X size={18} aria-hidden="true" />
                    </button>
                </header>
                <div className="management-dialog-body">
                    <p id="youtube-connect-description">
                        Sign in to Google to sync your subscriptions daily with
                        read-only access. If you hide Shorts, Feedfold adds a
                        filter to your YouTube folder. You can edit it in Rules.
                    </p>
                    {connect.error ? (
                        <div className="management-dialog-error" role="alert">
                            {errorMessage(connect.error)}
                        </div>
                    ) : null}
                </div>
                <footer className="management-dialog-footer">
                    <div>
                        <button
                            className="secondary-button"
                            type="button"
                            disabled={busy}
                            onClick={() => connect.mutate(false)}
                        >
                            Include Shorts
                        </button>
                        <button
                            className="primary-button"
                            type="button"
                            disabled={busy}
                            onClick={() => connect.mutate(true)}
                        >
                            Hide Shorts
                        </button>
                    </div>
                </footer>
            </Modal>
        </>
    );
}
