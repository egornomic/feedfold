import {
    createContext,
    use,
    useContext,
    useDeferredValue,
    useMemo,
} from "react";
import { folderBranchIds } from "../../../../shared/folder-tree.js";
import type { Article, Folder, Rule } from "../../../../shared/types.js";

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
                    feedId: rule.feedId,
                    folders:
                        rule.folderId === null
                            ? null
                            : folderBranchIds(rule.folderId, folders),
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
            return null;
        }
        const applicable = content.filters.filter(
            (filter) =>
                (filter.feedId === null || filter.feedId === feedId) &&
                (!filter.folders ||
                    (folderId !== null && filter.folders.has(folderId))),
        );
        const match = content.match(
            html,
            summary,
            applicable.map((f) => f.matcher),
        );
        if (!match) {
            return null;
        }
        const unit =
            match.sections === 0
                ? "paragraph"
                : match.sections === match.count
                  ? "section"
                  : "block";
        return {
            label: `${match.count} ${unit}${match.count === 1 ? "" : "s"} hidden`,
            html: match.filteredHtml(),
        };
    }, [content, feedId, folderId, html, summary]);
    return { loading: content === "loading", filtered };
}
