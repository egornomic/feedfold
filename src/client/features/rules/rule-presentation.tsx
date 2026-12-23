import { CheckCircle2, EyeOff, ListFilter } from "lucide-react";
import type { Rule, RuleAction, RuleField } from "../../../shared/types";
import { PassageFold } from "../../ui/passage-fold";

export const RULE_FIELD_LABELS: Record<RuleField, string> = {
    title: "Title",
    author: "Author",
    summary: "Summary",
    content: "Full content",
    media: "Media type",
    any: "Any text",
};

export function ruleConditionDescription(rule: Rule) {
    return rule.conditions
        .map((condition) =>
            condition.field === "paragraph"
                ? `Hide ${condition.target}s containing “${condition.pattern}”${condition.wholeWords ? ", whole words only" : ""}`
                : `${RULE_FIELD_LABELS[condition.field]} contains “${condition.pattern}”`,
        )
        .join(rule.conditionOperator === "and" ? " AND " : " OR ");
}

export const RULE_ACTION_COPY: Record<
    RuleAction,
    { label: string; shortLabel: string; description: string }
> = {
    hide_content: {
        label: "Hide from article",
        shortLabel: "Hide content",
        description:
            "Hide matching text when reading. Keep the original article.",
    },
    hide: {
        label: "Hide matching articles",
        shortLabel: "Hide matches",
        description:
            "Hide matches from feeds. Review them under Rules in Hidden articles.",
    },
    keep: {
        label: "Keep only matching articles",
        shortLabel: "Keep only",
        description:
            "Show only articles that match this or another enabled keep rule in this scope.",
    },
    mark_read: {
        label: "Mark matching articles as read",
        shortLabel: "Mark as read",
        description:
            "Keep matching articles available, but remove them from unread views.",
    },
};

export function RuleActionIcon({
    action,
    size,
}: {
    action: RuleAction;
    size: number;
}) {
    if (action === "hide_content") {
        return <PassageFold size={size} />;
    }
    if (action === "hide") {
        return <EyeOff aria-hidden="true" size={size} />;
    }
    if (action === "keep") {
        return <ListFilter aria-hidden="true" size={size} />;
    }
    return <CheckCircle2 aria-hidden="true" size={size} />;
}
