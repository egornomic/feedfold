import { useQuery } from "@tanstack/react-query";
import { EyeOff } from "lucide-react";
import { rulesQuery } from "../../../library/queries";
import { ruleConditionDescription } from "../../rules/rule-presentation";

const list = new Intl.ListFormat("en", { type: "disjunction" });

export function HiddenRules({
    ids,
    listDescriptionId,
}: {
    ids: number[];
    listDescriptionId?: string;
}) {
    // The reader already loads and refreshes the account's rules.
    const { data, isPending } = useQuery({ ...rulesQuery(), enabled: false });
    if (!data) {
        return (
            <span className="hidden-rules" id={listDescriptionId}>
                {isPending
                    ? "Loading rules…"
                    : "Could not load rules. Reload the feed."}
            </span>
        );
    }
    const rules = data.filter(
        (rule) =>
            rule.enabled &&
            rule.action !== "mark_read" &&
            ids.includes(rule.id),
    );
    if (!rules.length) {
        return null;
    }
    const names = (action: "hide" | "keep") =>
        rules
            .filter((rule) => rule.action === action)
            .map((rule) => `“${rule.name}”`);
    const hide = names("hide");
    const keep = names("keep");
    const reasons = [
        hide.length ? `Hidden by ${hide.join(", ")}` : null,
        keep.length
            ? `No match for keep ${keep.length === 1 ? "rule" : "rules"} ${list.format(keep)}`
            : null,
    ]
        .filter(Boolean)
        .join(" · ");
    if (listDescriptionId) {
        return (
            <span className="hidden-rules" id={listDescriptionId}>
                <EyeOff aria-hidden="true" size={15} />
                <span>{reasons}</span>
            </span>
        );
    }
    return (
        <details className="hidden-rules">
            <summary>{reasons}</summary>
            {rules.map((rule) => (
                <div key={rule.id}>
                    {rules.length > 1 ? <strong>{rule.name} · </strong> : null}
                    {ruleConditionDescription(rule)}
                </div>
            ))}
        </details>
    );
}
