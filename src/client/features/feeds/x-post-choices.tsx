import type { XPostOptions } from "../../../shared/x";
import "./x-post-choices.css";

const choices = [
    ["includeReplies", "Include replies to other accounts"],
    ["includeRetweets", "Include retweets without commentary"],
] as const;

export function XPostChoices({
    value,
    disabled,
    onChange,
    editing = false,
}: {
    value: XPostOptions;
    disabled: boolean;
    onChange: (options: XPostOptions) => void;
    editing?: boolean;
}) {
    return (
        <fieldset className="x-post-choices" aria-busy={disabled}>
            <legend>
                {editing
                    ? "Changes apply to new posts."
                    : "Includes original posts, threads and quotes with commentary."}
            </legend>
            {choices.map(([key, label]) => (
                <button
                    key={key}
                    type="button"
                    role="switch"
                    aria-checked={value[key]}
                    aria-disabled={disabled}
                    onClick={
                        disabled
                            ? undefined
                            : () => onChange({ ...value, [key]: !value[key] })
                    }
                >
                    {label}
                    <span
                        className={value[key] ? "switch is-on" : "switch"}
                        aria-hidden="true"
                    >
                        <span />
                    </span>
                </button>
            ))}
        </fieldset>
    );
}
