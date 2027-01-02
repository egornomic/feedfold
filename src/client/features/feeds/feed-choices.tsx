import type { XPostOptions } from "../../../shared/x";
import "./feed-choices.css";

interface ChoiceProps<T, Change = T> {
    value: T;
    disabled: boolean;
    onChange: (value: Change) => void;
    editing?: boolean;
}

function ChoiceSwitch({
    label,
    value,
    disabled,
    onChange,
}: ChoiceProps<boolean> & { label: string }) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={value}
            aria-disabled={disabled}
            onClick={disabled ? undefined : () => onChange(!value)}
        >
            {label}
            <span
                className={value ? "switch is-on" : "switch"}
                aria-hidden="true"
            >
                <span />
            </span>
        </button>
    );
}

export function ShortsChoice({ editing, ...props }: ChoiceProps<boolean>) {
    return (
        <fieldset className="feed-choices" aria-busy={props.disabled}>
            {editing && <legend>Changes apply to new uploads.</legend>}
            <ChoiceSwitch label="Include Shorts" {...props} />
        </fieldset>
    );
}

const choices = [
    ["includeReplies", "Include replies to other accounts"],
    ["includeRetweets", "Include retweets without commentary"],
] as const;

export function XPostChoices({
    value,
    disabled,
    onChange,
    editing,
}: ChoiceProps<XPostOptions, Partial<XPostOptions>>) {
    return (
        <fieldset className="feed-choices" aria-busy={disabled}>
            <legend>
                {editing
                    ? "Changes apply to new posts."
                    : "Includes original posts, threads and quotes with commentary."}
            </legend>
            {choices.map(([key, label]) => (
                <ChoiceSwitch
                    key={key}
                    label={label}
                    value={value[key]}
                    disabled={disabled}
                    onChange={(checked) => onChange({ [key]: checked })}
                />
            ))}
        </fieldset>
    );
}
