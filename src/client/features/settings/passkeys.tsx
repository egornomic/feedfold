import {
    browserSupportsWebAuthn,
    startRegistration,
} from "@simplewebauthn/browser";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, KeyRound, LoaderCircle, Pencil, Trash2, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { PasskeySummary } from "../../../shared/api/operations";
import { PASSKEY_NAME_MAX_LENGTH } from "../../../shared/auth";
import { api } from "../../api/api";
import { errorMessage } from "../../api/api-contract";
import { authConfigQuery } from "../../library/queries";
import { type AnimationOrigin, triggerCenter } from "../../ui/motion";
import { SettingsError, SettingsSection } from "./fields";
import { type SensitiveAction, useCredentialChange } from "./security";

type PasskeyChange =
    | { action: "add"; origin: AnimationOrigin }
    | { action: "remove"; origin: AnimationOrigin; id: string }
    | { action: "rename"; id: string; name: string };

async function registerPasskey() {
    const { ceremonyId, options } = await api.passkeyRegistrationOptions();
    const response = await startRegistration({ optionsJSON: options });
    await api.registerPasskey(ceremonyId, response);
}

export function PasskeySettings({
    passkeys,
    hasPassword,
    busy,
    runSensitive,
    showToast,
}: {
    passkeys: PasskeySummary[];
    hasPassword: boolean;
    busy: boolean;
    runSensitive: SensitiveAction;
    showToast: (message: string) => void;
}) {
    const config = useQuery(authConfigQuery);
    const passkeysAvailable =
        !!config.data?.passkeysAvailable && browserSupportsWebAuthn();
    const [editingPasskeyId, setEditingPasskeyId] = useState<string | null>(
        null,
    );
    const change = useMutation({
        ...useCredentialChange(),
        async mutationFn(request: PasskeyChange) {
            switch (request.action) {
                case "add":
                    await runSensitive(registerPasskey, request.origin);
                    return "Passkey added";
                case "remove":
                    await runSensitive(
                        () => api.deletePasskey(request.id),
                        request.origin,
                    );
                    return "Passkey removed";
                case "rename":
                    await api.renamePasskey(request.id, request.name);
                    return "Passkey renamed";
            }
        },
        onSuccess(message) {
            setEditingPasskeyId(null);
            showToast(message);
        },
    });
    const error = config.error ?? change.error;
    return (
        <SettingsSection title="Passkeys">
            <div className="account-setting-heading">
                <div>
                    <p>
                        Sign in with your device lock, fingerprint, face, or
                        security key.
                    </p>
                    {!passkeysAvailable && !config.isPending && (
                        <p>Passkeys require a supported browser and HTTPS.</p>
                    )}
                </div>
                <div className="settings-item-actions">
                    <button
                        className="secondary-button"
                        type="button"
                        disabled={!passkeysAvailable || busy}
                        onClick={(event) =>
                            change.mutate({
                                action: "add",
                                origin: triggerCenter(event.currentTarget),
                            })
                        }
                    >
                        {change.isPending &&
                        change.variables.action === "add" ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={15}
                            />
                        ) : (
                            <KeyRound aria-hidden="true" size={15} />
                        )}
                        Add passkey
                    </button>
                </div>
            </div>
            {passkeys.length > 0 ? (
                <ul className="settings-item-list">
                    {passkeys.map((passkey) => (
                        <li key={passkey.id}>
                            <div className="settings-item-copy">
                                {editingPasskeyId === passkey.id ? (
                                    <PasskeyName
                                        passkey={passkey}
                                        busy={busy}
                                        onCancel={() =>
                                            setEditingPasskeyId(null)
                                        }
                                        onSave={(name) =>
                                            change.mutate({
                                                action: "rename",
                                                id: passkey.id,
                                                name,
                                            })
                                        }
                                    />
                                ) : (
                                    <strong dir="auto" title={passkey.name}>
                                        {passkey.name}
                                    </strong>
                                )}
                                <p>
                                    Added{" "}
                                    {new Date(
                                        passkey.createdAt,
                                    ).toLocaleDateString()}
                                    {passkey.lastUsedAt
                                        ? " · Last used " +
                                          `${new Date(passkey.lastUsedAt).toLocaleDateString()}`
                                        : " · Never used"}
                                </p>
                            </div>
                            {editingPasskeyId === passkey.id ? null : (
                                <div className="settings-list-actions">
                                    <button
                                        className="icon-button"
                                        type="button"
                                        aria-label={`Rename ${passkey.name}`}
                                        disabled={busy}
                                        onClick={() => {
                                            setEditingPasskeyId(passkey.id);
                                            change.reset();
                                        }}
                                    >
                                        <Pencil aria-hidden="true" size={15} />
                                    </button>
                                    {hasPassword || passkeys.length > 1 ? (
                                        <button
                                            className="icon-button danger-action"
                                            type="button"
                                            aria-label={`Remove ${passkey.name}`}
                                            disabled={busy}
                                            onClick={(event) =>
                                                change.mutate({
                                                    action: "remove",
                                                    id: passkey.id,
                                                    origin: triggerCenter(
                                                        event.currentTarget,
                                                    ),
                                                })
                                            }
                                        >
                                            <Trash2
                                                aria-hidden="true"
                                                size={15}
                                            />
                                        </button>
                                    ) : null}
                                </div>
                            )}
                        </li>
                    ))}
                </ul>
            ) : null}
            {error &&
                !(
                    error instanceof DOMException &&
                    error.name === "NotAllowedError"
                ) && <SettingsError message={errorMessage(error)} />}
        </SettingsSection>
    );
}

function PasskeyName({
    passkey,
    busy,
    onCancel,
    onSave,
}: {
    passkey: PasskeySummary;
    busy: boolean;
    onCancel: () => void;
    onSave: (name: string) => void;
}) {
    const [passkeyName, setPasskeyName] = useState(passkey.name);
    const passkeyNameRef = useRef<HTMLInputElement>(null);
    useLayoutEffect(() => {
        passkeyNameRef.current?.focus();
        passkeyNameRef.current?.select();
    }, []);
    return (
        <form
            className="passkey-rename-form"
            onSubmit={(event) => {
                event.preventDefault();
                const name = passkeyName.trim();
                if (!name) {
                    return;
                }
                if (name === passkey.name) {
                    onCancel();
                } else {
                    onSave(name);
                }
            }}
        >
            <label className="sr-only" htmlFor={`passkey-name-${passkey.id}`}>
                Passkey name
            </label>
            <input
                ref={passkeyNameRef}
                id={`passkey-name-${passkey.id}`}
                type="text"
                value={passkeyName}
                maxLength={PASSKEY_NAME_MAX_LENGTH}
                required
                disabled={busy}
                onKeyDown={(event) => {
                    if (event.key !== "Escape") {
                        return;
                    }
                    event.preventDefault();
                    onCancel();
                }}
                onChange={(event) => setPasskeyName(event.target.value)}
            />
            <button
                className="icon-button passkey-save-name"
                type="submit"
                aria-label="Save passkey name"
                disabled={busy || !passkeyName.trim()}
            >
                {busy ? (
                    <LoaderCircle
                        className="spin"
                        aria-hidden="true"
                        size={15}
                    />
                ) : (
                    <Check aria-hidden="true" size={15} />
                )}
            </button>
            <button
                className="icon-button"
                type="button"
                aria-label="Cancel renaming passkey"
                disabled={busy}
                onClick={onCancel}
            >
                <X aria-hidden="true" size={15} />
            </button>
        </form>
    );
}
