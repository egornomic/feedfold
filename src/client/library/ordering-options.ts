import { folderPreferences } from "../../shared/reading/ordering";
import {
    ARTICLE_ORDERINGS,
    type ArticleOrdering,
    SORT_DIRECTIONS,
    type SortDirection,
} from "../../shared/reading-options";
import type { BootstrapData } from "../../shared/types";

export const orderingLabels: Record<ArticleOrdering, string> = {
    chronological: "Chronological",
    balanced: "Balanced",
};

export const orderingOptions = ARTICLE_ORDERINGS.map((value) => ({
    value,
    label: orderingLabels[value],
}));
const directionLabels: Record<SortDirection, string> = {
    newest: "Newest first",
    oldest: "Oldest first",
};
export const directionOptions = SORT_DIRECTIONS.map((value) => ({
    value,
    label: directionLabels[value],
}));

export function inheritedOrderOptions(
    { settings, folders }: Pick<BootstrapData, "settings" | "folders">,
    folderId: number | null,
    scope: "feed" | "folder",
) {
    const { ordering, sortDirection } = folderPreferences(
        settings,
        folders,
    )(folderId);
    const source =
        folderId === null
            ? "account default"
            : scope === "feed"
              ? "folder direction"
              : "parent folder";
    const inherited = (label: string) => ({
        value: null,
        label: `Use ${source} (${label})`,
    });
    return {
        ordering: [inherited(orderingLabels[ordering]), ...orderingOptions],
        direction: [
            inherited(directionLabels[sortDirection]),
            ...directionOptions,
        ],
    };
}
