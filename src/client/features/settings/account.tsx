import { useIsMutating, useMutation, useQuery } from "@tanstack/react-query";
import { LoaderCircle, Trash2, X } from "lucide-react";
import { type SubmitEvent, useState } from "react";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "../../../shared/auth";
import { api } from "../../api/api";
import { errorMessage } from "../../api/api-contract";
import { clearReaderPreferences } from "../../session/preferences";
import { DialogError, Modal, useDialog } from "../../ui/dialog";
import { type AnimationOrigin, triggerCenter } from "../../ui/motion";
import { SettingsError, SettingsSection, useFocusAfterSave } from "./fields";
import { PasskeySettings } from "./passkeys";
import {
    accountMutationKey,
    passkeysQuery,
    type SensitiveAction,
    submitOrigin,
    useCredentialChange,
} from "./security";

export function AccountSettingsSection({
    userId,
    onAccountDeleted,
    showToast,
    runSensitive,
}: {
    userId: string;
    onAccountDeleted: () => void;
    showToast: (message: string) => void;
    runSensitive: SensitiveAction;
}) {
    const credentials = useQuery(passkeysQuery);
    const busy = useIsMutating({ mutationKey: accountMutationKey }) > 0;
    const { hasPassword = false, passkeys = [] } = credentials.data ?? {};
    const actions = {
        busy: busy || !credentials.data,
        showToast,
        runSensitive,
    };
    return (
        <>
            {credentials.error && (
                <SettingsError message={errorMessage(credentials.error)} />
            )}
            <PasskeySettings
                passkeys={passkeys}
                hasPassword={hasPassword}
                {...actions}
            />
            <PasswordSettings
                hasPassword={hasPassword}
                hasPasskey={passkeys.length > 0}
                {...actions}
            />
            <DeleteAccount
                userId={userId}
                onAccountDeleted={onAccountDeleted}
                busy={busy}
                runSensitive={runSensitive}
            />
        </>
    );
}

function PasswordSettings({
    hasPassword,
    hasPasskey,
    busy,
    showToast,
    runSensitive,
}: {
    hasPassword: boolean;
    hasPasskey: boolean;
    busy: boolean;
    showToast: (message: string) => void;
    runSensitive: SensitiveAction;
}) {
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const password = useMutation({
        ...useCredentialChange(),
        mutationFn: ({
            remove,
            origin,
        }: {
            remove: boolean;
            origin: AnimationOrigin | undefined;
        }) =>
            runSensitive(
                () =>
                    remove
                        ? api.removePassword()
                        : api.changePassword(newPassword),
                origin,
            ),
        onSuccess(_, { remove }) {
            setNewPassword("");
            setConfirmPassword("");
            showToast(
                remove
                    ? "Password removed"
                    : "Password changed. Other sessions were signed out",
            );
        },
    });
    const focusAfterSave = useFocusAfterSave(busy);
    function changePassword(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault();
        if (newPassword !== confirmPassword) {
            return;
        }
        focusAfterSave(event.currentTarget.querySelector("input"));
        password.mutate({ remove: false, origin: submitOrigin(event) });
    }
    return (
        <SettingsSection
            title="Password"
            description={`Use at least ${PASSWORD_MIN_LENGTH} characters.`}
        >
            <form className="password-change-form" onSubmit={changePassword}>
                <label>
                    <span>New password</span>
                    <input
                        type="password"
                        autoComplete="new-password"
                        value={newPassword}
                        minLength={PASSWORD_MIN_LENGTH}
                        maxLength={PASSWORD_MAX_LENGTH}
                        required
                        disabled={password.isPending}
                        onChange={(event) => setNewPassword(event.target.value)}
                    />
                </label>
                <label>
                    <span>Confirm new password</span>
                    <input
                        type="password"
                        autoComplete="new-password"
                        value={confirmPassword}
                        minLength={PASSWORD_MIN_LENGTH}
                        maxLength={PASSWORD_MAX_LENGTH}
                        required
                        disabled={password.isPending}
                        onChange={(event) =>
                            setConfirmPassword(event.target.value)
                        }
                    />
                </label>
                <button
                    className="secondary-button"
                    type="submit"
                    disabled={
                        busy ||
                        newPassword.length < PASSWORD_MIN_LENGTH ||
                        newPassword !== confirmPassword
                    }
                >
                    {password.isPending ? (
                        <LoaderCircle
                            className="spin"
                            aria-hidden="true"
                            size={15}
                        />
                    ) : null}
                    {hasPassword ? "Change password" : "Add password"}
                </button>
            </form>
            {hasPassword && hasPasskey ? (
                <div className="account-setting-heading">
                    <p>Remove your password to sign in with passkeys only.</p>
                    <button
                        className="danger-button"
                        type="button"
                        disabled={busy}
                        onClick={(event) =>
                            password.mutate({
                                remove: true,
                                origin: triggerCenter(event.currentTarget),
                            })
                        }
                    >
                        Remove password
                    </button>
                </div>
            ) : null}
            {password.error && (
                <SettingsError message={errorMessage(password.error)} />
            )}
        </SettingsSection>
    );
}

function DeleteAccount({
    userId,
    onAccountDeleted,
    busy,
    runSensitive,
}: {
    userId: string;
    onAccountDeleted: () => void;
    busy: boolean;
    runSensitive: SensitiveAction;
}) {
    const deletion = useMutation({
        mutationKey: accountMutationKey,
        mutationFn: (origin: AnimationOrigin | undefined) =>
            runSensitive(() => api.deleteAccount(), origin),
        onSuccess() {
            clearReaderPreferences(userId);
            onAccountDeleted();
        },
    });
    const deletingAccount = deletion.isPending;
    const accountDialog = useDialog(deletion.reset, { autoOpen: false });
    return (
        <>
            <SettingsSection title="Delete account">
                <div className="account-setting-heading account-delete-setting">
                    <p>
                        Permanently delete your subscriptions, reading state,
                        passkeys, and saved API keys.
                    </p>
                    <button
                        className="danger-button"
                        type="button"
                        disabled={busy}
                        onClick={(event) =>
                            accountDialog.open(
                                triggerCenter(event.currentTarget),
                            )
                        }
                    >
                        <Trash2 aria-hidden="true" size={15} />
                        Delete account
                    </button>
                </div>
            </SettingsSection>

            <Modal
                dialog={accountDialog}
                className="management-dialog passkey-dialog"
                aria-labelledby="account-delete-dialog-title"
                dismissible={!deletingAccount}
            >
                <form
                    onSubmit={(event) => {
                        event.preventDefault();
                        deletion.mutate(submitOrigin(event));
                    }}
                >
                    <header className="management-dialog-heading">
                        <span className="dialog-icon" aria-hidden="true">
                            <Trash2 size={16} />
                        </span>
                        <div>
                            <h2 id="account-delete-dialog-title">
                                Delete account
                            </h2>
                            <p>
                                This cannot be undone. Every browser will be
                                signed out.
                            </p>
                        </div>
                        <button
                            className="icon-button"
                            type="button"
                            disabled={deletingAccount}
                            onClick={accountDialog.close}
                            aria-label="Close account deletion"
                        >
                            <X aria-hidden="true" size={18} />
                        </button>
                    </header>
                    <div className="management-dialog-body passkey-dialog-body">
                        <p className="account-delete-warning">
                            This permanently deletes this account and all
                            private data.
                        </p>
                        {deletion.error ? (
                            <DialogError
                                message={errorMessage(deletion.error)}
                            />
                        ) : null}
                    </div>
                    <footer className="management-dialog-footer">
                        <span />
                        <div>
                            <button
                                className="secondary-button"
                                type="button"
                                disabled={deletingAccount}
                                onClick={accountDialog.close}
                            >
                                Cancel
                            </button>
                            <button
                                className="danger-button"
                                type="submit"
                                disabled={deletingAccount}
                            >
                                {deletingAccount ? (
                                    <LoaderCircle
                                        className="spin"
                                        aria-hidden="true"
                                        size={15}
                                    />
                                ) : null}
                                Delete account
                            </button>
                        </div>
                    </footer>
                </form>
            </Modal>
        </>
    );
}
