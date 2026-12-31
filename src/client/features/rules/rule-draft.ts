import type { Article, RuleField } from "../../../shared/types.js";
import type { AnimationOrigin } from "../../ui/motion.js";

export interface RuleFormDraft {
    id: number;
    name: string;
    article: Article;
    articleIndex: number;
    origin: AnimationOrigin;
    feedId: number | null;
    field: RuleField;
    pattern: string;
}

export interface RuleFormPreset {
    content?: { article: Article; full: boolean; sourceLine: string };
    name?: string;
    feedId?: number | null;
    folderId?: number;
    field?: RuleField;
    pattern?: string;
}

const FILTER_RULE_NAME_TEXT_LIMIT = 72;

export function filterRuleName(text: string): string {
    const label =
        text.length > FILTER_RULE_NAME_TEXT_LIMIT
            ? `${text.slice(0, FILTER_RULE_NAME_TEXT_LIMIT - 1).trimEnd()}…`
            : text;
    return `Filter: ${label}`;
}
