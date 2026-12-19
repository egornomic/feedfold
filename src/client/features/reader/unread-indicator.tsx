import { useReaderPreferences } from "../../app/session-state";
import { formatNumber } from "../../ui/number-format";

export function ArticleCount({ count }: { count: number }) {
    const exactCount = formatNumber(count);

    return (
        <span className="nav-count" title={exactCount}>
            <span aria-hidden="true">{count > 999 ? "999+" : count}</span>
            <span className="sr-only">{exactCount}</span>
        </span>
    );
}

export function UnreadIndicator({
    count,
    variant,
}: {
    count: number;
    variant: "navigation" | "filter" | "summary";
}) {
    const showCounts = useReaderPreferences((state) => state.showUnreadCounts);
    if (!showCounts && count === 0) {
        return variant === "filter" ? "Unread" : null;
    }

    const dot = <span className="unread-dot" aria-hidden="true" />;
    switch (variant) {
        case "navigation":
            return showCounts ? (
                <ArticleCount count={count} />
            ) : (
                <span className="nav-count" title="Unread articles">
                    {dot}
                    <span className="sr-only">Unread articles</span>
                </span>
            );
        case "filter":
            return (
                <>
                    {showCounts ? <span>{formatNumber(count)}</span> : dot}{" "}
                    Unread
                </>
            );
        case "summary":
            return (
                <span>
                    {showCounts ? <strong>{formatNumber(count)}</strong> : dot}{" "}
                    unread
                </span>
            );
    }
}
