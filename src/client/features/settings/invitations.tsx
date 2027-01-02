import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import type { ApiOutput } from "../../../shared/api/operations";
import type { InvitationSummary } from "../../../shared/auth";
import { INVITE_EXPIRATION_DAYS } from "../../../shared/auth";
import { api } from "../../api/api";
import { appUrl } from "../../platform/app-url";
import { copyText } from "../../platform/clipboard";
import { errorMessage } from "../../ui/error-message.js";
import { SettingsError, SettingsSection } from "./fields";

type InvitationStatus = "Available" | "Expired" | "Revoked" | "Used";

function invitationStatus(invitation: InvitationSummary): InvitationStatus {
    if (invitation.redeemedAt) {
        return "Used";
    }
    if (invitation.revokedAt) {
        return "Revoked";
    }
    if (invitation.expiresAt <= new Date().toISOString()) {
        return "Expired";
    }
    return "Available";
}

function ShareInvite({ code }: { code: string }) {
    const [copyFailed, setCopyFailed] = useState(false);
    async function copyCreatedInvitation(value: string, confirmation: string) {
        try {
            await copyText(value);
            setCopyFailed(false);
            toast(confirmation);
        } catch {
            setCopyFailed(true);
        }
    }
    return (
        <div className="invitation-share" role="status">
            <label className="form-field" htmlFor="created-invite-code">
                <span>Invite code</span>
                <input
                    id="created-invite-code"
                    value={code}
                    readOnly
                    onFocus={(event) => event.target.select()}
                />
            </label>
            <div className="settings-item-actions">
                <button
                    type="button"
                    className="primary-button"
                    onClick={() =>
                        void copyCreatedInvitation(
                            new URL(
                                `${appUrl("/join")}#${code}`,
                                window.location.origin,
                            ).href,
                            "Invite link copied",
                        )
                    }
                >
                    Copy invite link
                </button>
                <button
                    type="button"
                    className="secondary-button"
                    onClick={() =>
                        void copyCreatedInvitation(code, "Invite code copied")
                    }
                >
                    Copy code
                </button>
            </div>
            <p className="account-setting-note">
                Copy it now. If you lose the code, you can replace an unused
                invite. Invites expire after {INVITE_EXPIRATION_DAYS} days.
            </p>
            {copyFailed && (
                <SettingsError message="Could not copy. Select and copy the code above." />
            )}
        </div>
    );
}

type InvitationAction =
    { create: true } | { replace: string } | { revoke: string };

export function InvitationsSection() {
    const overviewQuery = useQuery({
        queryKey: ["invitations"],
        queryFn: api.invitations,
        staleTime: 0,
        gcTime: 0,
    });
    const [issued, setIssued] = useState<ApiOutput<"createInvitation"> | null>(
        null,
    );
    const change = useMutation({
        mutationFn: async (action: InvitationAction) => {
            if ("revoke" in action) {
                await api.revokeInvitation(action.revoke);
                if (issued?.id === action.revoke) {
                    setIssued(null);
                }
                toast("Invite revoked");
                return;
            }
            const replacing = "replace" in action;
            setIssued(
                await api.createInvitation(
                    replacing ? action.replace : undefined,
                ),
            );
            toast(replacing ? "Invite replaced" : "Invite created");
        },
        onSettled: () => overviewQuery.refetch(),
    });
    const overview = overviewQuery.data;
    const error = change.error ?? overviewQuery.error;
    if (!overview?.enabled) {
        return error ? <SettingsError message={errorMessage(error)} /> : null;
    }
    const { allowance } = overview;
    const invitations = overview.invitations.map((invite) => ({
        ...invite,
        status: invitationStatus(invite),
    }));
    const available = invitations.filter(
        (invite) => invite.status === "Available",
    );
    const canCreate =
        allowance.kind === "unlimited" ||
        (allowance.remaining > 0 && !available.length);
    const busy = change.isPending;
    return (
        <SettingsSection
            title="Invites"
            description={
                allowance.kind === "unlimited"
                    ? "Invite as many people as you like. Each invite can be used once."
                    : allowance.remaining === 0
                      ? "Your invite was used. Its recipient now has an invite to share."
                      : "Invite one person. They’ll get an invite of their own."
            }
            busy={busy}
        >
            <div className="account-setting-block">
                {canCreate && (
                    <div className="settings-item-actions">
                        <button
                            type="button"
                            className="secondary-button"
                            disabled={busy}
                            onClick={() => change.mutate({ create: true })}
                        >
                            Create invite
                        </button>
                    </div>
                )}
                {issued &&
                    available.some((invite) => invite.id === issued.id) && (
                        <ShareInvite key={issued.id} code={issued.code} />
                    )}
                {invitations.length > 0 && (
                    <ul className="settings-item-list invitation-list">
                        {invitations.map(
                            ({ id, number, status, expiresAt, createdAt }) => {
                                const active = status === "Available";
                                return (
                                    <li key={id}>
                                        <div className="settings-item-copy">
                                            <strong>Invite {number}</strong>
                                            <p>
                                                {status} ·{" "}
                                                {active ? "Expires" : "Created"}{" "}
                                                {new Date(
                                                    active
                                                        ? expiresAt
                                                        : createdAt,
                                                ).toLocaleDateString()}
                                            </p>
                                        </div>
                                        {active && (
                                            <div className="settings-item-actions">
                                                <button
                                                    type="button"
                                                    className="secondary-button"
                                                    disabled={busy}
                                                    aria-label={`Replace invite ${number}`}
                                                    onClick={() =>
                                                        change.mutate({
                                                            replace: id,
                                                        })
                                                    }
                                                >
                                                    Replace
                                                </button>
                                                <button
                                                    type="button"
                                                    className="secondary-button"
                                                    disabled={busy}
                                                    aria-label={`Revoke invite ${number}`}
                                                    onClick={() =>
                                                        change.mutate({
                                                            revoke: id,
                                                        })
                                                    }
                                                >
                                                    Revoke
                                                </button>
                                            </div>
                                        )}
                                    </li>
                                );
                            },
                        )}
                    </ul>
                )}
            </div>
            {error && <SettingsError message={errorMessage(error)} />}
        </SettingsSection>
    );
}
