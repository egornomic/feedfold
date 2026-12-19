import type { MouseEventHandler, ReactNode } from "react";

export function Kbd({ children }: { children: ReactNode }) {
    if (typeof children === "string" && children.startsWith("⌘")) {
        return (
            <kbd>
                <span className="command-key">⌘</span>
                {children.slice(1)}
            </kbd>
        );
    }
    return <kbd>{children}</kbd>;
}

export function IconButton({
    label,
    children,
    pressed,
    disabled,
    tooltip = false,
    onClick,
    className = "",
}: {
    label: string;
    children: ReactNode;
    pressed?: boolean;
    disabled?: boolean;
    tooltip?: boolean;
    onClick: MouseEventHandler<HTMLButtonElement>;
    className?: string;
}) {
    return (
        <button
            className={`icon-button ${className}`}
            type="button"
            aria-label={label}
            title={tooltip ? undefined : label}
            data-tooltip={tooltip ? label : undefined}
            aria-pressed={pressed}
            disabled={disabled}
            onClick={onClick}
        >
            {children}
        </button>
    );
}
