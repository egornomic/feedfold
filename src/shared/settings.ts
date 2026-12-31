import type { CustomPromptChange } from "./api/inputs.js";
import type { ApiInput } from "./api/operations.js";
import type { AiCustomPrompt, AppSettings } from "./types.js";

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

export function changedCustomPromptIds(
    previous: AiCustomPrompt[],
    next: AiCustomPrompt[],
) {
    const prompts = new Map(next.map(({ id, prompt }) => [id, prompt]));
    return previous
        .filter(({ id, prompt }) => prompts.get(id) !== prompt)
        .map(({ id }) => id);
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
