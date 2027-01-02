import { useCallback, useState } from "react";
import type { Article } from "../../../../shared/types.js";

// A publisher can revise an article while its summary or translation is loading.
export function useArticlePanels<T>(empty: T, outdated?: (state: T) => T) {
    const [panels, setPanels] = useState(
        () => new Map<number, { revision: number; state: T }>(),
    );
    const read = useCallback(
        (article: Article | null) => {
            const panel = article && panels.get(article.id);
            if (!panel) {
                return empty;
            }
            return panel.revision === article.contentRevision
                ? panel.state
                : (outdated?.(panel.state) ?? empty);
        },
        [panels, empty, outdated],
    );
    const update = useCallback(
        (article: Article, transition: (state: T) => T) => {
            const { id, contentRevision: revision } = article;
            setPanels((current) => {
                const panel = current.get(id);
                if (panel && panel.revision > revision) {
                    return current;
                }
                const previous =
                    panel?.revision === revision ? panel.state : empty;
                const state = transition(previous);
                return state === previous
                    ? current
                    : new Map(current).set(id, { revision, state });
            });
        },
        [empty],
    );
    const discard = useCallback((matches?: (state: T) => boolean) => {
        setPanels((current) =>
            matches
                ? new Map(
                      [...current].filter(([, panel]) => !matches(panel.state)),
                  )
                : new Map(),
        );
    }, []);
    return { read, update, discard };
}
