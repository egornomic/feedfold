import type { AiCustomPrompt } from "./ai.js";
import type { CustomPromptChange } from "./api/inputs.js";
import type { ApiInput } from "./api/operations.js";
import type { AppSettings } from "./types.js";

export const PROMPT_CONFLICT =
    "This prompt changed or was deleted elsewhere. Review your draft before saving again.";

// Each edit identifies the saved prompt the reader saw. Other prompts can
// change independently, even while the save request is in transit.
function applyCustomPromptChanges(
    current: AiCustomPrompt[],
    changes: CustomPromptChange[],
): AiCustomPrompt[] | null {
    const prompts = new Map(current.map((item) => [item.id, item]));
    for (const change of changes) {
        if ("add" in change) {
            if (prompts.has(change.add.id)) {
                return null;
            }
            prompts.set(change.add.id, change.add);
            continue;
        }
        const previous = "edit" in change ? change.edit : change.remove;
        const saved = prompts.get(previous.id);
        if (saved?.name !== previous.name || saved.prompt !== previous.prompt) {
            return null;
        }
        if ("remove" in change) {
            prompts.delete(previous.id);
        } else {
            prompts.set(previous.id, {
                id: previous.id,
                name: change.name,
                prompt: change.prompt,
            });
        }
    }
    return [...prompts.values()];
}

// A null ID identifies the default prompt. Renames keep the saved text.
export function changedSummaryPromptIds(
    previous: AppSettings,
    next: AppSettings,
) {
    const changed = new Set<string | null>();
    if (previous.summaryPrompt !== next.summaryPrompt) {
        changed.add(null);
    }
    const prompts = new Map(
        next.customPrompts.map(({ id, prompt }) => [id, prompt]),
    );
    for (const { id, prompt } of previous.customPrompts) {
        if (prompts.get(id) !== prompt) {
            changed.add(id);
        }
    }
    return changed;
}

export function applySettings(
    current: AppSettings,
    { customPromptChanges, ...changes }: ApiInput<"updateSettings">,
): AppSettings | null {
    const customPrompts = customPromptChanges
        ? applyCustomPromptChanges(current.customPrompts, customPromptChanges)
        : current.customPrompts;
    return customPrompts ? { ...current, ...changes, customPrompts } : null;
}
