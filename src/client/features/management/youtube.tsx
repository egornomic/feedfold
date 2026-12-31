import { useMutation, useQuery } from "@tanstack/react-query";
import { Link2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { appUrl, errorMessage } from "../../api/api-contract";
import { httpRequest } from "../../api/http-request";
import { connectYouTube, youtubeQuery } from "../../api/query";
import { useRequestMutation } from "../../api/use-request-mutation";
import { Modal, useDialog } from "../../ui/dialog";
import { triggerCenter } from "../../ui/motion";
import { SettingsSection } from "./shared";
import "./dialogs.css";

type YouTubeActivity =
    | {
          phase: "idle";
          message: { kind: "notice" | "error"; text: string } | null;
      }
    | { phase: "confirming-disconnect"; error: string | null }
    | { phase: "working"; action: "disconnect" | "status" };

const IDLE: YouTubeActivity = { phase: "idle", message: null };

export function YouTubeSettings({ userId }: { userId: string }) {
    const statusQuery = useQuery(youtubeQuery(userId));
    const status = statusQuery.data ?? null;
    const { run: mutateRequest } = useRequestMutation();
    const [activity, setActivity] = useState<YouTubeActivity>(IDLE);
    const busy = activity.phase === "working";
    const actionError =
        activity.phase === "confirming-disconnect"
            ? activity.error
            : activity.phase === "idle" && activity.message?.kind === "error"
              ? activity.message.text
              : null;
    const error =
        actionError ??
        (statusQuery.error ? errorMessage(statusQuery.error) : null);
    const notice =
        activity.phase === "idle" && activity.message?.kind === "notice"
            ? activity.message.text
            : null;
    const confirmDisconnect =
        activity.phase === "confirming-disconnect" ||
        (activity.phase === "working" && activity.action === "disconnect");
    const headers = { "X-Feedfold-Account": userId };

    useEffect(() => {
        const url = new URL(window.location.href);
        const result = url.searchParams.get("youtube");
        if (result) {
            setActivity({
                phase: "idle",
                message: {
                    kind: "notice",
                    text:
                        result === "connected"
                            ? "YouTube connected and subscriptions synced."
                            : result === "cancelled"
                              ? "YouTube connection cancelled. Your feeds have not changed."
                              : "YouTube could not finish connecting. Check " +
                                "the connection status below and try again.",
                },
            });
            url.searchParams.delete("youtube");
            window.history.replaceState(window.history.state, "", url);
        }
    }, []);

    const act = async (
        action: "disconnect-keep" | "disconnect-remove" | "status",
    ) => {
        const disconnecting = action !== "status";
        setActivity({
            phase: "working",
            action: disconnecting ? "disconnect" : "status",
        });
        try {
            let notice: string | null = null;
            if (disconnecting) {
                const removeFeeds = action === "disconnect-remove";
                await mutateRequest(() =>
                    httpRequest<void>("/api/youtube", {
                        method: "DELETE",
                        headers,
                        body: JSON.stringify({ removeFeeds }),
                    }),
                );
                notice = removeFeeds
                    ? "YouTube disconnected. Imported channels and their " +
                      "reading history were removed."
                    : "YouTube disconnected. Imported channels and their " +
                      "reading history were kept.";
            }
            await statusQuery.refetch();
            setActivity({
                phase: "idle",
                message: notice ? { kind: "notice", text: notice } : null,
            });
        } catch (caught) {
            await statusQuery.refetch();
            setActivity(
                disconnecting
                    ? {
                          phase: "confirming-disconnect",
                          error: errorMessage(caught),
                      }
                    : {
                          phase: "idle",
                          message: {
                              kind: "error",
                              text: errorMessage(caught),
                          },
                      },
            );
        }
    };

    if (status && !status.available) {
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
                                    onClick={() => void act("status")}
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
                            onClick={() =>
                                setActivity({
                                    phase: "confirming-disconnect",
                                    error: null,
                                })
                            }
                        >
                            Disconnect
                        </button>
                    ) : (
                        <ConnectYouTube userId={userId} disabled={busy} />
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
                            onClick={() => setActivity(IDLE)}
                        >
                            Cancel
                        </button>
                        <button
                            className="secondary-button"
                            type="button"
                            disabled={busy}
                            onClick={() => void act("disconnect-keep")}
                        >
                            Disconnect and keep channels
                        </button>
                        <button
                            className="danger-button"
                            type="button"
                            disabled={busy}
                            onClick={() => void act("disconnect-remove")}
                        >
                            Disconnect and remove channels
                        </button>
                    </div>
                </div>
            ) : null}
            {error || status?.error ? (
                <div className="setting-row" role="alert">
                    <p>{error ?? status?.error}</p>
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
    userId,
    secondary = false,
    disabled = false,
}: {
    userId: string;
    secondary?: boolean;
    disabled?: boolean;
}) {
    const connect = useMutation({
        mutationFn: (filterShorts: boolean) =>
            connectYouTube(userId, filterShorts),
    });
    const connectDialog = useDialog(connect.reset, { autoOpen: false });
    const busy = connect.isPending;
    return (
        <>
            <button
                className={secondary ? "secondary-button" : "primary-button"}
                type="button"
                aria-haspopup="dialog"
                disabled={disabled || busy}
                onClick={(event) =>
                    connectDialog.open(triggerCenter(event.currentTarget))
                }
            >
                {secondary && <Link2 aria-hidden="true" size={16} />}
                Connect YouTube
            </button>
            <Modal
                dialog={connectDialog}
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
