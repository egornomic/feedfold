import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Edit3, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import type { AiCustomPrompt } from "../../../shared/ai";
import { ApiError } from "../../../shared/api/error.js";
import type { SettingsInput } from "../../../shared/api/inputs";
import type { AppSettings } from "../../../shared/types";
import { readerKeys } from "../../library/cache";
import { settingsMutation } from "../../library/settings";
import { Modal, useDialog } from "../../ui/dialog";
import { errorMessage } from "../../ui/error-message.js";
import { triggerCenter } from "../../ui/motion";
import { SettingsError, SettingsSection, useFocusAfterSave } from "./fields";
import { CustomPromptForm, DefaultPromptsForm } from "./prompt-editor";

type Editor = "defaults" | "new" | AiCustomPrompt;

export function PromptSettings({ settings }: { settings: AppSettings }) {
    const client = useQueryClient();
    const [editor, setEditor] = useState<Editor | null>(null);
    const addPromptRef = useRef<HTMLButtonElement>(null);
    const change = useMutation({
        ...settingsMutation,
        async onError(caught) {
            if (caught instanceof ApiError && caught.status === 409) {
                await client.invalidateQueries({
                    queryKey: readerKeys.bootstrap,
                });
            }
        },
    });
    const error = change.error && errorMessage(change.error);
    const busy = change.isPending;
    const focusAfterSave = useFocusAfterSave(busy);
    const dialog = useDialog(
        () => {
            setEditor(null);
            change.reset();
        },
        { autoOpen: false },
    );

    function open(trigger: HTMLButtonElement, editor: Editor) {
        change.reset();
        setEditor(editor);
        dialog.open(triggerCenter(trigger));
    }
    function remove(prompt: AiCustomPrompt) {
        if (!window.confirm(`Delete the custom prompt “${prompt.name}”?`)) {
            return;
        }
        focusAfterSave(addPromptRef.current);
        change.mutate(
            { customPromptChanges: [{ remove: prompt }] },
            {
                onSuccess: () => toast("Custom prompt deleted"),
            },
        );
    }

    const form = {
        busy,
        error,
        clearError: () => {
            if (change.isError) {
                change.reset();
            }
        },
        close: dialog.close,
        save(values: SettingsInput, message: string) {
            change.mutate(values, {
                onSuccess() {
                    toast(message);
                    dialog.close();
                },
            });
        },
    };

    return (
        <>
            <SettingsSection title="Prompts" saving={busy}>
                <div className="setting-row">
                    <div>
                        <strong>Default prompts</strong>
                        <p>
                            Set the instructions used by the Summarize and
                            Translate actions.
                        </p>
                    </div>
                    <button
                        className="secondary-button"
                        type="button"
                        disabled={busy}
                        onClick={(event) => {
                            open(event.currentTarget, "defaults");
                        }}
                    >
                        <Edit3 aria-hidden="true" size={15} />
                        Edit defaults
                    </button>
                </div>

                <div className="setting-row">
                    <div>
                        <strong>Custom prompts</strong>
                        <p>
                            Add named instructions that you can run from an
                            article's AI menu.
                        </p>
                    </div>
                    <button
                        ref={addPromptRef}
                        className="secondary-button"
                        type="button"
                        disabled={busy}
                        onClick={(event) => open(event.currentTarget, "new")}
                    >
                        <Plus aria-hidden="true" size={15} />
                        Add prompt
                    </button>
                </div>
                {settings.customPrompts.length > 0 ? (
                    <ul className="settings-item-list custom-prompt-list">
                        {settings.customPrompts.map((prompt) => (
                            <li key={prompt.id}>
                                <div className="settings-item-copy">
                                    <strong dir="auto" title={prompt.name}>
                                        {prompt.name}
                                    </strong>
                                    <p dir="auto">{prompt.prompt}</p>
                                </div>
                                <div className="settings-list-actions">
                                    <button
                                        className="icon-button"
                                        type="button"
                                        disabled={busy}
                                        aria-label={`Edit ${prompt.name}`}
                                        onClick={(event) =>
                                            open(event.currentTarget, prompt)
                                        }
                                    >
                                        <Edit3 aria-hidden="true" size={15} />
                                    </button>
                                    <button
                                        className="icon-button danger-action"
                                        type="button"
                                        disabled={busy}
                                        aria-label={`Delete ${prompt.name}`}
                                        onClick={() => remove(prompt)}
                                    >
                                        <Trash2 aria-hidden="true" size={15} />
                                    </button>
                                </div>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="custom-prompts-empty">
                        No custom prompts. Add one to create another article
                        action.
                    </p>
                )}
                {!editor && error ? <SettingsError message={error} /> : null}
            </SettingsSection>

            {editor && (
                <Modal
                    dialog={dialog}
                    className={
                        editor === "defaults"
                            ? "management-dialog is-wide ai-prompt-dialog"
                            : "management-dialog custom-prompt-dialog"
                    }
                    aria-labelledby="prompt-dialog-title"
                    dismissible={!busy}
                >
                    {editor === "defaults" ? (
                        <DefaultPromptsForm {...form} settings={settings} />
                    ) : (
                        <CustomPromptForm
                            {...form}
                            original={editor === "new" ? null : editor}
                            prompts={settings.customPrompts}
                        />
                    )}
                </Modal>
            )}
        </>
    );
}
