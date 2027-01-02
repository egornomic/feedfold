import { Edit3, LoaderCircle, MessageSquareText, X } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import type { AiCustomPrompt } from "../../../shared/ai";
import {
    AI_PROMPT_MAX_LENGTH,
    DEFAULT_ARTICLE_SUMMARY_PROMPT,
    DEFAULT_ARTICLE_TRANSLATION_PROMPT,
} from "../../../shared/ai-prompts";
import type { AppSettings } from "../../../shared/types";
import { DialogError } from "../../ui/dialog";
import { type SettingsChange, useSettingDraft } from "./fields";

interface PromptFormProps {
    save: (values: SettingsChange, message: string) => void;
    close: () => void;
    clearError: () => void;
    busy: boolean;
    error: string | null;
}

function PromptHeading({
    title,
    description,
    icon: Icon,
    close,
    busy,
}: Pick<PromptFormProps, "close" | "busy"> & {
    title: string;
    description: string;
    icon: typeof Edit3;
}) {
    return (
        <header className="management-dialog-heading">
            <span className="dialog-icon" aria-hidden="true">
                <Icon size={16} />
            </span>
            <div>
                <h2 id="prompt-dialog-title">{title}</h2>
                <p>{description}</p>
            </div>
            <button
                className="icon-button"
                type="button"
                disabled={busy}
                onClick={close}
                aria-label="Close prompt editor"
            >
                <X aria-hidden="true" size={18} />
            </button>
        </header>
    );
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
    const promptChanges: SettingsChange = {};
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
            <PromptHeading
                title="Edit default prompts"
                description="Edit the instructions behind the Summarize and Translate actions."
                icon={Edit3}
                close={close}
                busy={busy}
            />
            <div className="management-dialog-body ai-prompt-dialog-body">
                <label className="ai-prompt-field" htmlFor="ai-summary-prompt">
                    <span>Summary prompt</span>
                    <p id="ai-summary-prompt-help">
                        Controls the structure, detail, and tone of summaries.
                    </p>
                    <textarea
                        data-dialog-initial-focus
                        id="ai-summary-prompt"
                        value={summaryPrompt}
                        rows={12}
                        maxLength={AI_PROMPT_MAX_LENGTH}
                        required
                        disabled={busy}
                        aria-describedby="ai-summary-prompt-help"
                        onChange={(event) => {
                            setSummaryPrompt(event.target.value);
                            clearError();
                        }}
                    />
                </label>
                <label
                    className="ai-prompt-field"
                    htmlFor="ai-translation-prompt"
                >
                    <span>Translation prompt</span>
                    <p id="ai-translation-prompt-help">
                        Keep the JSON and data-translation-id requirements so
                        translated articles can be rebuilt.
                    </p>
                    <textarea
                        id="ai-translation-prompt"
                        value={translationPrompt}
                        rows={12}
                        maxLength={AI_PROMPT_MAX_LENGTH}
                        required
                        disabled={busy}
                        aria-describedby="ai-translation-prompt-help"
                        onChange={(event) => {
                            setTranslationPrompt(event.target.value);
                            clearError();
                        }}
                    />
                </label>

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
            <PromptHeading
                title={original ? "Edit custom prompt" : "Add custom prompt"}
                description="Write the task only. feedfold adds the article title and text."
                icon={MessageSquareText}
                close={close}
                busy={busy}
            />
            <div className="management-dialog-body custom-prompt-dialog-body">
                <label htmlFor="custom-prompt-name">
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
                <label htmlFor="custom-prompt-text">
                    <span>Prompt</span>
                    <p id="custom-prompt-text-help">
                        Tell the AI how to analyze or transform the article.
                    </p>
                    <textarea
                        id="custom-prompt-text"
                        value={prompt}
                        rows={10}
                        maxLength={AI_PROMPT_MAX_LENGTH}
                        required
                        disabled={busy}
                        aria-describedby="custom-prompt-text-help"
                        onChange={(event) => {
                            setPrompt(event.target.value);
                            clearError();
                        }}
                    />
                </label>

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
