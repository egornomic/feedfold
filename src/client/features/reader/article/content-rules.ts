import {
    createContext,
    use,
    useContext,
    useDeferredValue,
    useMemo,
} from "react";
import { ruleScope } from "../../../../shared/folder-tree.js";
import type { Rule } from "../../../../shared/rules.js";
import type { Article, Folder } from "../../../../shared/types.js";

type Engine = typeof import("../../../../shared/content-filter.js");
let engine: Promise<Engine> | undefined;

function loadEngine() {
    engine ??= import("../../../../shared/content-filter.js");
    return engine;
}

// Keep the HTML parser out of the initial download for readers without content rules.
export function useContentFilters(
    currentRules: Rule[] | null,
    folders: Folder[],
) {
    // Keep the open reader and its dialog mounted while the first rule loads the parser.
    const rules = useDeferredValue(currentRules);
    const active = rules?.some(
        (rule) => rule.enabled && rule.action === "hide_content",
    );
    const module = active ? use(loadEngine()) : null;
    return useMemo(() => {
        if (!rules) {
            return "loading" as const;
        }
        if (!module) {
            return null;
        }
        const filters = rules.flatMap((rule) => {
            const condition = rule.conditions[0];
            if (!rule.enabled || condition?.field !== "paragraph") {
                return [];
            }
            return [
                {
                    applies: ruleScope(rule, folders),
                    matcher: module.contentMatcher(condition),
                },
            ];
        });
        return { filters, match: module.matchContent };
    }, [module, rules, folders]);
}

export const ContentFilters =
    createContext<ReturnType<typeof useContentFilters>>(null);

export function useFilteredContent(article: Article, full: boolean) {
    const content = useContext(ContentFilters);
    const { feedId, folderId, summary } = article;
    const html = full ? article.contentHtml : article.feedContentHtml;
    const filtered = useMemo(() => {
        if (!content || content === "loading") {
            return undefined;
        }
        const filters = content.filters.flatMap(({ applies, matcher }) =>
            applies({ feedId, folderId }) ? [matcher] : [],
        );
        const match = content.match(html, summary, filters);
        return match?.filteredHtml();
    }, [content, feedId, folderId, html, summary]);
    return { loading: content === "loading", filtered };
}
