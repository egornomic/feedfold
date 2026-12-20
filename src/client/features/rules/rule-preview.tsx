import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ApiInput } from "../../../shared/api/operations";
import type { RulePreview as Preview } from "../../../shared/types";
import { api } from "../../api/api";
import { formatNumber } from "../../ui/number-format";

function previewSummary(data: Preview, showMatches: boolean) {
    if (!data.total) {
        return "No articles in this selection";
    }
    const count = showMatches
        ? data.matchedCount
        : data.total - data.matchedCount;
    const label = showMatches ? "Matches" : "Non-matches";
    return `${label} · ${formatNumber(count)} of ${formatNumber(data.total)} ${data.total === 1 ? "article" : "articles"}`;
}

export function RulePreview({
    criteria,
}: {
    criteria: ApiInput<"previewRule">;
}) {
    const [showMatches, setShowMatches] = useState(true);
    const { data, isError, isPlaceholderData, refetch } = useQuery({
        queryKey: ["rule-preview", criteria],
        queryFn: async ({ signal }) => {
            await new Promise((resolve) => window.setTimeout(resolve, 300));
            signal.throwIfAborted();
            return api.previewRule(criteria, signal);
        },
        placeholderData: keepPreviousData,
        gcTime: 0,
        retry: false,
    });
    const examples = showMatches ? data?.matches : data?.nonMatches;

    return (
        <div
            className="rule-preview"
            aria-busy={!isError && (!data || isPlaceholderData)}
        >
            <div className="rule-preview-heading">
                <strong aria-live="polite">
                    {isError
                        ? "Preview unavailable"
                        : !data || isPlaceholderData
                          ? "Checking articles…"
                          : previewSummary(data, showMatches)}
                </strong>
                {isError && (
                    <button
                        className="quiet-button"
                        type="button"
                        onClick={() => void refetch()}
                    >
                        Try again
                    </button>
                )}
                {data && data.total > 0 && (
                    <button
                        className="quiet-button"
                        type="button"
                        onClick={() => setShowMatches(!showMatches)}
                    >
                        {showMatches ? "Show non-matches" : "Show matches"}
                    </button>
                )}
            </div>
            {examples && examples.length > 0 && (
                <ul
                    aria-label={
                        showMatches
                            ? "Matching articles"
                            : "Non-matching articles"
                    }
                >
                    {examples.map(({ id, title, feedTitle }) => (
                        <li key={id}>
                            <span title={title}>{title}</span>
                            <small title={feedTitle}>{feedTitle}</small>
                        </li>
                    ))}
                </ul>
            )}
            {data && data.total > 0 && examples?.length === 0 && (
                <span>
                    {showMatches
                        ? "No matching articles."
                        : "All articles match."}
                </span>
            )}
        </div>
    );
}
