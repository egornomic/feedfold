import type { ReactNode, Ref } from "react";

interface Choice {
    label: string;
    icon?: ReactNode;
    ariaLabel?: string;
    ref?: Ref<HTMLButtonElement>;
}

export function RuleSwitch({
    legend,
    className = "",
    first,
    second,
    showSecond,
    onChange,
}: {
    legend: string;
    className?: string;
    first: Choice;
    second: Choice;
    showSecond: boolean;
    onChange: (second: boolean) => void;
}) {
    return (
        <fieldset className={`segmented-control ${className}`}>
            <legend className="sr-only">{legend}</legend>
            {[first, second].map(({ label, icon, ariaLabel, ref }, index) => (
                <button
                    key={label}
                    type="button"
                    ref={ref}
                    aria-label={ariaLabel}
                    aria-pressed={showSecond === (index === 1)}
                    onClick={() => onChange(index === 1)}
                >
                    {icon} {label}
                </button>
            ))}
        </fieldset>
    );
}
