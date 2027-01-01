import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { type FormEvent, type SubmitEvent, useRef, useState } from "react";
import { toast } from "sonner";
import {
    AI_PROVIDER_LABELS,
    type AiProvider,
    type AiSettings,
    YOUTUBE_SUMMARY_PROVIDER,
} from "../../../shared/ai";
import { api } from "../../api/api";
import { errorMessage } from "../../api/api-contract";
import { applySavedSettings } from "../../library/settings";
import { isDesktopApp } from "../../platform/desktop";
import { DropdownSelect } from "../../ui/dropdown";
import { type AnimationOrigin, triggerCenter } from "../../ui/motion";
import { SettingsError, SettingsSection, useFocusAfterSave } from "./fields";
import { type SensitiveAction, submitOrigin } from "./security";

export function AiConnection({
    aiSettings,
    runSensitive,
}: {
    aiSettings: AiSettings;
    runSensitive: SensitiveAction;
}) {
    const client = useQueryClient();
    const activeFeature = aiSettings.features.articleSummary;
    const savedProvider = activeFeature?.provider ?? "gemini";
    const savedModel =
        activeFeature?.model ??
        aiSettings.providers.find((provider) => provider.id === savedProvider)
            ?.defaultModel ??
        "";
    const [providerId, setProviderId] = useState<AiProvider>(savedProvider);
    const [modelId, setModelId] = useState(savedModel);
    const [previousFeature, setPreviousFeature] = useState({
        provider: savedProvider,
        model: savedModel,
    });
    const [apiKey, setApiKey] = useState("");
    const [showKey, setShowKey] = useState(false);
    const modelInputRef = useRef<HTMLInputElement>(null);
    const keyInputRef = useRef<HTMLInputElement>(null);
    if (
        previousFeature.provider !== savedProvider ||
        previousFeature.model !== savedModel
    ) {
        // A pending key also pins the provider, even when the model itself is untouched.
        const dirty =
            providerId !== previousFeature.provider ||
            modelId.trim() !== previousFeature.model ||
            apiKey.length > 0;
        const matchesSaved =
            providerId === savedProvider && modelId.trim() === savedModel;
        if (!dirty || matchesSaved) {
            setPreviousFeature({ provider: savedProvider, model: savedModel });
            if (!dirty) {
                setProviderId(savedProvider);
                setModelId(savedModel);
            }
        }
    }

    const provider = aiSettings.providers.find(
        (option) => option.id === providerId,
    );
    const providerLabel = AI_PROVIDER_LABELS[providerId];
    const modelChanged =
        activeFeature?.provider !== providerId ||
        activeFeature.model !== modelId.trim();
    const updateModel = () =>
        api.updateAiModel({ provider: providerId, model: modelId.trim() });
    const clearKey = () => {
        setApiKey("");
        setShowKey(false);
    };
    const model = useMutation({
        mutationFn: updateModel,
        onSuccess(settings) {
            applySavedSettings(client, { aiSettings: settings });
            toast("AI provider and model saved");
        },
    });
    const key = useMutation({
        mutationFn: async ({
            remove,
            origin,
        }: {
            remove: boolean;
            origin: AnimationOrigin | undefined;
        }) => {
            if (remove) {
                const updated = await runSensitive(
                    () => api.deleteAiProviderKey(providerId),
                    origin,
                );
                clearKey();
                applySavedSettings(client, { aiSettings: updated });
                toast(`${providerLabel} API key removed`);
                return;
            }
            const saved = await runSensitive(
                () => api.saveAiProviderKey(providerId, apiKey.trim()),
                origin,
            );
            clearKey();
            try {
                const updated = await updateModel();
                applySavedSettings(client, { aiSettings: updated });
                toast(
                    `${providerLabel} API key saved for summaries and translations`,
                );
            } catch (caught) {
                applySavedSettings(client, { aiSettings: saved });
                throw new Error(
                    `${providerLabel} API key saved. Could not save the model. ${errorMessage(caught)}`,
                    { cause: caught },
                );
            }
        },
    });
    const busy = model.isPending || key.isPending;
    const disabled = busy || !aiSettings.credentialStorageAvailable;
    const focusAfterSave = useFocusAfterSave(busy);
    if (!provider) {
        return null;
    }
    const error = model.error ?? key.error;
    function clearError() {
        if (model.isError) {
            model.reset();
        }
        if (key.isError) {
            key.reset();
        }
    }
    function saveModel(event: FormEvent) {
        event.preventDefault();
        if (!modelId.trim()) {
            return;
        }
        clearError();
        focusAfterSave(modelInputRef.current);
        model.mutate();
    }
    function saveKey(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!apiKey.trim() || !modelId.trim()) {
            return;
        }
        clearError();
        focusAfterSave(keyInputRef.current);
        key.mutate({ remove: false, origin: submitOrigin(event) });
    }
    const removeKey = (trigger: HTMLButtonElement) => {
        if (
            !window.confirm(
                `Remove the ${providerLabel} API key from this device?`,
            )
        ) {
            return;
        }

        clearError();
        focusAfterSave(keyInputRef.current);
        key.mutate({ remove: true, origin: triggerCenter(trigger) });
    };
    return (
        <SettingsSection title="AI connection" saving={busy}>
            {!aiSettings.credentialStorageAvailable ? (
                <div
                    className="ai-settings-warning with-inline-icon"
                    role="alert"
                >
                    <AlertTriangle aria-hidden="true" size={17} />
                    <span>
                        {isDesktopApp
                            ? "Secure API-key storage is unavailable on this Mac."
                            : "Secure key storage is unavailable in this " +
                              "browser. Use HTTPS and allow site storage."}
                    </span>
                </div>
            ) : null}

            <div className="setting-row">
                <label htmlFor="ai-summary-provider">
                    <strong>Provider</strong>
                    <p>
                        Use this provider for text summaries and translations.
                        YouTube summaries use{" "}
                        {AI_PROVIDER_LABELS[YOUTUBE_SUMMARY_PROVIDER]}.
                    </p>
                </label>
                <div className="ai-provider-control">
                    <DropdownSelect
                        id="ai-summary-provider"
                        value={providerId}
                        disabled={disabled}
                        options={aiSettings.providers.map((option) => ({
                            value: option.id,
                            label: `${option.label}${option.configured ? " (key saved)" : ""}`,
                        }))}
                        onChange={(value) => {
                            const nextProviderId = value as AiProvider;
                            const nextProvider = aiSettings.providers.find(
                                (option) => option.id === nextProviderId,
                            );
                            if (!nextProvider) {
                                return;
                            }
                            setProviderId(nextProviderId);
                            setModelId(
                                activeFeature?.provider === nextProviderId
                                    ? activeFeature.model
                                    : nextProvider.defaultModel,
                            );
                            clearKey();
                            clearError();
                            window.requestAnimationFrame(() =>
                                modelInputRef.current?.focus(),
                            );
                        }}
                    />
                </div>
            </div>

            <div className="setting-row">
                <label htmlFor="ai-summary-model">
                    <strong>Model</strong>
                    <p id="ai-summary-model-help">
                        Enter the exact {provider.label} model ID. Default:{" "}
                        <code>{provider.defaultModel}</code>.
                    </p>
                </label>
                <form className="ai-model-form" onSubmit={saveModel}>
                    <input
                        ref={modelInputRef}
                        id="ai-summary-model"
                        type="text"
                        value={modelId}
                        placeholder={provider.defaultModel}
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        maxLength={200}
                        required
                        aria-describedby="ai-summary-model-help"
                        disabled={disabled}
                        onChange={(event) => {
                            setModelId(event.target.value);
                            clearError();
                        }}
                    />
                    <button
                        className="secondary-button"
                        type="submit"
                        disabled={!modelId.trim() || !modelChanged || disabled}
                    >
                        {model.isPending ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={15}
                            />
                        ) : null}
                        Save model
                    </button>
                </form>
            </div>

            <div className="setting-row ai-key-row">
                <div>
                    <strong>{provider.label} API key</strong>
                    <p id="ai-api-key-help">
                        {provider.configured
                            ? "A key is saved on this device. Enter a new " +
                              "key only if you want to replace it."
                            : isDesktopApp
                              ? "Your key is protected by this Mac’s Keychain."
                              : "Your browser encrypts this key before " +
                                "saving it. AI works automatically here; " +
                                "enter the key again on another browser or " +
                                "after signing out."}
                    </p>
                </div>
                <form className="ai-key-form" onSubmit={saveKey}>
                    <div className="ai-key-input">
                        <label className="sr-only" htmlFor="ai-api-key">
                            {provider.label} API key
                        </label>
                        <input
                            ref={keyInputRef}
                            id="ai-api-key"
                            type={showKey ? "text" : "password"}
                            value={apiKey}
                            placeholder={
                                provider.configured
                                    ? "Paste a replacement key"
                                    : "Paste API key"
                            }
                            autoComplete="new-password"
                            autoCapitalize="none"
                            spellCheck={false}
                            aria-describedby="ai-api-key-help"
                            disabled={disabled}
                            onChange={(event) => {
                                setApiKey(event.target.value);
                                clearError();
                            }}
                        />
                        <button
                            className="icon-button"
                            type="button"
                            disabled={!apiKey || busy}
                            aria-label={
                                showKey ? "Hide API key" : "Show API key"
                            }
                            aria-pressed={showKey}
                            onClick={() => setShowKey((current) => !current)}
                        >
                            {showKey ? (
                                <EyeOff aria-hidden="true" size={16} />
                            ) : (
                                <Eye aria-hidden="true" size={16} />
                            )}
                        </button>
                    </div>
                    <button
                        className="primary-button"
                        type="submit"
                        disabled={!apiKey.trim() || !modelId.trim() || disabled}
                    >
                        {key.isPending && !key.variables.remove ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={15}
                            />
                        ) : null}
                        {provider.configured ? "Replace key" : "Save key"}
                    </button>
                    {provider.configured ? (
                        <button
                            className="secondary-button ai-key-remove"
                            type="button"
                            disabled={disabled}
                            onClick={(event) => removeKey(event.currentTarget)}
                        >
                            Remove key
                        </button>
                    ) : null}
                </form>
            </div>

            {error ? <SettingsError message={errorMessage(error)} /> : null}
        </SettingsSection>
    );
}
