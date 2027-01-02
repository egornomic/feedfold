import { useMutation } from "@tanstack/react-query";
import { Link2, X } from "lucide-react";
import { useRef } from "react";
import { errorMessage } from "../../api/api-contract";
import { Modal, useDialog } from "../../ui/dialog";
import "./connect.css";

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
                        <div
                            className="management-dialog-error with-inline-icon"
                            role="alert"
                        >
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
