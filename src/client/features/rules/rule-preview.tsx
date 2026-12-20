import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import type { ApiInput } from "../../../shared/api/operations";
import { api } from "../../api/api";
import { routeUrl } from "../../app/route";
import { isDesktopApp } from "../../platform/desktop";
import { formatNumber } from "../../ui/number-format";

function matchSummary(shown: number, count: number) {
    if (!count) {
        return null;
    }
    if (count === 1) {
        return "1 match";
    }
    const total = `${formatNumber(count)} matches`;
    return shown < count ? `Showing ${shown} of ${total}` : total;
}

export function RulePreview({
    criteria,
    complete,
}: {
    criteria: ApiInput<"previewRule">;
    complete: boolean;
}) {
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
    const matches = data?.matches ?? [];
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
                          matchSummary(matches.length, data.matchedCount)}
                </span>
            </div>
            {!complete && (
                <p>Enter text for each condition to see matching articles.</p>
            )}
            {isError && (
                <div className="rule-preview-error">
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
            {!checking && data && !matches.length && (
                <p role="status">
                    {data.total
                        ? "No matching articles."
                        : "No articles in this selection."}
                </p>
            )}
            {matches.length > 0 && (
                <ul aria-label="Matching articles">
                    {matches.map(({ id, title, feedTitle }) => (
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
                                <span className="rule-preview-article">
                                    <span>{title}</span>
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
            )}
        </section>
    );
}
