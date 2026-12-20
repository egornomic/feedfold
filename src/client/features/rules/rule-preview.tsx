import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import type { ApiInput } from "../../../shared/api/operations";
import { api } from "../../api/api";
import { routeUrl } from "../../app/route";
import { isDesktopApp } from "../../platform/desktop";
import { formatNumber } from "../../ui/number-format";

export function RulePreview({
    criteria,
    complete,
}: {
    criteria: ApiInput<"previewRule">;
    complete: boolean;
}) {
    const [showMatches, setShowMatches] = useState(true);
    const { data, isError, isPlaceholderData, refetch } = useQuery({
        queryKey: ["rule-preview", criteria],
        enabled: complete,
        queryFn: async ({ signal }) => {
            await new Promise((resolve) => window.setTimeout(resolve, 300));
            signal.throwIfAborted();
            return api.previewRule(criteria, signal);
        },
        placeholderData: (previous) => (complete ? previous : undefined),
        gcTime: 0,
        retry: false,
    });
    const checking = complete && !isError && (!data || isPlaceholderData);
    const canOpenTab = !checking && !isDesktopApp();
    const examples = showMatches ? data?.matches : data?.nonMatches;
    return (
        <section
            className="rule-preview"
            aria-labelledby="rule-preview-heading"
            aria-busy={checking}
        >
            <div className="rule-preview-heading">
                <h3 id="rule-preview-heading">Preview</h3>
                <span aria-live="polite">
                    {checking
                        ? "Checking…"
                        : data &&
                          `${formatNumber(data.total)} ${data.total === 1 ? "article" : "articles"}`}
                </span>
            </div>
            {!complete && (
                <p>Enter text for each condition to see matching articles.</p>
            )}
            {isError && (
                <div>
                    <p>Preview unavailable.</p>
                    <button
                        className="quiet-button"
                        type="button"
                        onClick={() => void refetch()}
                    >
                        Try again
                    </button>
                </div>
            )}
            {data?.total === 0 && <p>No articles in this selection.</p>}
            {data && data.total > 0 && (
                <>
                    <div className="rule-preview-filters" aria-live="polite">
                        <button
                            type="button"
                            aria-pressed={showMatches}
                            onClick={() => setShowMatches(true)}
                        >
                            Matches{" "}
                            <span>{formatNumber(data.matchedCount)}</span>
                        </button>
                        <button
                            type="button"
                            aria-pressed={!showMatches}
                            onClick={() => setShowMatches(false)}
                        >
                            Non-matches{" "}
                            <span>
                                {formatNumber(data.total - data.matchedCount)}
                            </span>
                        </button>
                    </div>
                    {examples?.length ? (
                        <ul
                            aria-label={
                                showMatches
                                    ? "Matching articles"
                                    : "Non-matching articles"
                            }
                        >
                            {examples.map(({ id, title, feedTitle }) => (
                                <li key={id}>
                                    <a
                                        href={
                                            canOpenTab
                                                ? routeUrl({
                                                      kind: "article",
                                                      articleId: id,
                                                  })
                                                : undefined
                                        }
                                        target="_blank"
                                        rel="noopener noreferrer"
                                    >
                                        <span>
                                            {title}
                                            <small>{feedTitle}</small>
                                        </span>
                                        {canOpenTab && (
                                            <>
                                                <span className="sr-only">
                                                    {" "}
                                                    (opens in a new tab)
                                                </span>
                                                <ArrowUpRight
                                                    size={16}
                                                    aria-hidden="true"
                                                />
                                            </>
                                        )}
                                    </a>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p>
                            {showMatches
                                ? "No matching articles."
                                : "All articles match."}
                        </p>
                    )}
                </>
            )}
        </section>
    );
}
