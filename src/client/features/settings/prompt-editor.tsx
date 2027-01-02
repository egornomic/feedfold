import { Edit3, LoaderCircle, MessageSquareText } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import type { AiCustomPrompt } from "../../../shared/ai";
import {
    AI_PROMPT_MAX_LENGTH,
    DEFAULT_ARTICLE_SUMMARY_PROMPT,
    DEFAULT_ARTICLE_TRANSLATION_PROMPT,
} from "../../../shared/ai-prompts";
import type { SettingsInput } from "../../../shared/api/inputs";
import type { AppSettings } from "../../../shared/types";
import { DialogError, DialogHeading } from "../../ui/dialog";
import { useSettingDraft } from "./fields";

interface PromptFormProps {
    save: (values: SettingsInput, message: string) => void;
    close: () => void;
    clearError: () => void;
    busy: boolean;
    error: string | null;
}

function PromptActions({
    close,
    busy,
    label,
    enabled,
    children,
}: Pick<PromptFormProps, "close" | "busy"> & {
    label: string;
    enabled: boolean;
    children?: ReactNode;
}) {
    return (
        <footer className="management-dialog-footer">
            {children ?? <span />}
            <div>
                <button
                    type="button"
                    className="secondary-button"
                    disabled={busy}
                    onClick={close}
                >
                    Cancel
                </button>
                <button
                    type="submit"
                    className="primary-button"
                    disabled={busy || !enabled}
                >
                    {busy ? (
                        <LoaderCircle
                            className="spin"
                            aria-hidden="true"
                            size={15}
                        />
                    ) : null}
                    {label}
                </button>
            </div>
        </footer>
    );
}

function PromptField({
    id,
    label,
    help,
    value,
    onChange,
    busy,
    clearError,
    initialFocus,
    rows = 12,
}: Pick<PromptFormProps, "busy" | "clearError"> & {
    id: string;
    label: string;
    help: string;
    value: string;
    onChange: (value: string) => void;
    initialFocus?: boolean;
    rows?: number;
}) {
    return (
        <label className="ai-prompt-field" htmlFor={id}>
            <span>{label}</span>
            <p id={`${id}-help`}>{help}</p>
            <textarea
                data-dialog-initial-focus={initialFocus}
                id={id}
                value={value}
                rows={rows}
                maxLength={AI_PROMPT_MAX_LENGTH}
                required
                disabled={busy}
                aria-describedby={`${id}-help`}
                onChange={(event) => {
                    onChange(event.target.value);
                    clearError();
                }}
            />
        </label>
    );
}

export function DefaultPromptsForm({
    settings,
    busy,
    error,
    save,
    clearError,
    close,
}: PromptFormProps & { settings: AppSettings }) {
    const [summaryPrompt, setSummaryPrompt] = useSettingDraft(
        settings.summaryPrompt,
    );
    const [translationPrompt, setTranslationPrompt] = useSettingDraft(
        settings.translationPrompt,
    );
    const promptChanges: SettingsInput = {};
    if (summaryPrompt.trim() !== settings.summaryPrompt) {
        promptChanges.summaryPrompt = summaryPrompt.trim();
    }
    if (translationPrompt.trim() !== settings.translationPrompt) {
        promptChanges.translationPrompt = translationPrompt.trim();
    }
    const promptsChanged = Object.keys(promptChanges).length > 0;
    const defaultPromptsSelected =
        summaryPrompt.trim() === DEFAULT_ARTICLE_SUMMARY_PROMPT &&
        translationPrompt.trim() === DEFAULT_ARTICLE_TRANSLATION_PROMPT;

    const enabled =
        promptsChanged && !!summaryPrompt.trim() && !!translationPrompt.trim();
    function submit(event: FormEvent) {
        event.preventDefault();
        if (enabled) {
            save(promptChanges, "Default AI prompts saved");
        }
    }
    return (
        <form className="ai-prompt-dialog-form" onSubmit={submit}>
            <DialogHeading
                titleId="prompt-dialog-title"
                closeLabel="Close prompt editor"
                title="Edit default prompts"
                detail="Edit the instructions behind the Summarize and Translate actions."
                icon={<Edit3 size={16} />}
                onClose={close}
                busy={busy}
            />
            <div className="management-dialog-body ai-prompt-dialog-body">
                <PromptField
                    id="ai-summary-prompt"
                    label="Summary prompt"
                    help="Controls the structure, detail, and tone of summaries."
                    value={summaryPrompt}
                    onChange={setSummaryPrompt}
                    busy={busy}
                    clearError={clearError}
                    initialFocus
                />
                <PromptField
                    id="ai-translation-prompt"
                    label="Translation prompt"
                    help="Keep the JSON and data-translation-id requirements so translated articles can be rebuilt."
                    value={translationPrompt}
                    onChange={setTranslationPrompt}
                    busy={busy}
                    clearError={clearError}
                />

                {error ? <DialogError message={error} /> : null}
            </div>
            <PromptActions
                close={close}
                busy={busy}
                enabled={enabled}
                label="Save prompts"
            >
                <button
                    type="button"
                    className="secondary-button"
                    disabled={busy || defaultPromptsSelected}
                    onClick={() => {
                        setSummaryPrompt(DEFAULT_ARTICLE_SUMMARY_PROMPT);
                        setTranslationPrompt(
                            DEFAULT_ARTICLE_TRANSLATION_PROMPT,
                        );
                        clearError();
                    }}
                >
                    Restore defaults
                </button>
            </PromptActions>
        </form>
    );
}

export function CustomPromptForm({
    prompts,
    original,
    busy,
    error,
    save,
    clearError,
    close,
}: PromptFormProps & {
    prompts: AiCustomPrompt[];
    original: AiCustomPrompt | null;
}) {
    const saved = prompts.find((item) => item.id === original?.id);
    const [name, setName] = useSettingDraft(
        saved?.name ?? original?.name ?? "",
    );
    const [prompt, setPrompt] = useSettingDraft(
        saved?.prompt ?? original?.prompt ?? "",
    );
    const removed = !!original && !saved;
    const message =
        error ??
        (removed
            ? "This prompt was deleted. You can save the draft as a new prompt."
            : null);
    const enabled = !!name.trim() && !!prompt.trim();
    function submit(event: FormEvent) {
        event.preventDefault();
        if (!enabled) {
            return;
        }
        const values = { name: name.trim(), prompt: prompt.trim() };
        const change = saved
            ? { edit: saved, ...values }
            : { add: { id: crypto.randomUUID(), ...values } };
        save(
            { customPromptChanges: [change] },
            saved ? "Custom prompt updated" : "Custom prompt added",
        );
    }
    return (
        <form className="custom-prompt-form" onSubmit={submit}>
            <DialogHeading
                titleId="prompt-dialog-title"
                closeLabel="Close prompt editor"
                title={original ? "Edit custom prompt" : "Add custom prompt"}
                detail="Write the task only. feedfold adds the article title and text."
                icon={<MessageSquareText size={16} />}
                onClose={close}
                busy={busy}
            />
            <div className="management-dialog-body custom-prompt-dialog-body">
                <label className="ai-prompt-field" htmlFor="custom-prompt-name">
                    <span>Name</span>
                    <p id="custom-prompt-name-help">
                        This name appears in the article's AI menu.
                    </p>
                    <input
                        data-dialog-initial-focus
                        id="custom-prompt-name"
                        type="text"
                        value={name}
                        maxLength={80}
                        required
                        disabled={busy}
                        aria-describedby="custom-prompt-name-help"
                        onChange={(event) => {
                            setName(event.target.value);
                            clearError();
                        }}
                    />
                </label>
                <PromptField
                    id="custom-prompt-text"
                    label="Prompt"
                    help="Tell the AI how to analyze or transform the article."
                    value={prompt}
                    onChange={setPrompt}
                    busy={busy}
                    clearError={clearError}
                    rows={10}
                />

                {message ? <DialogError message={message} /> : null}
            </div>
            <PromptActions
                close={close}
                busy={busy}
                enabled={enabled}
                label={
                    removed
                        ? "Save as new"
                        : original
                          ? "Save prompt"
                          : "Add prompt"
                }
            />
        </form>
    );
}
