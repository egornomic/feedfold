import { ChevronDown } from "lucide-react";

export function PassageFold({ size = 26 }: { size?: number }) {
    return (
        <svg
            className="passage-fold"
            aria-hidden="true"
            width={size}
            height={(size * 24) / 26}
            viewBox="0 0 26 24"
            fill="currentColor"
        >
            <g>
                <path d="M3 3h20v6H3z" />
                <path d="M7 6h12" />
            </g>
            <g>
                <path d="M3 9h20v6H3z" />
                <path d="M7 12h12" />
            </g>
            <g>
                <path d="M3 15h20v6H3z" />
                <path d="M7 18h7" />
            </g>
        </svg>
    );
}

export function PassageToggle({
    unit,
    count,
    open,
    onToggle,
}: {
    unit: string;
    count: number;
    open: boolean;
    onToggle: () => void;
}) {
    const label = `${count} ${unit}${count === 1 ? "" : "s"}`;
    return (
        <button
            type="button"
            className="article-content-notice"
            aria-expanded={open}
            onClick={onToggle}
        >
            <PassageFold />
            <span>{open ? "Original text" : `${label} hidden`}</span>
            <span className="passage-seam" aria-hidden="true" />
            <span className="passage-action">
                {open ? "Apply filters" : "Show original"}
                <ChevronDown aria-hidden="true" size={16} />
            </span>
        </button>
    );
}
