import { folderPreferences } from "../../../shared/article-ordering";
import {
    ARTICLE_ORDERINGS,
    type ArticleOrdering,
    type SortDirection,
} from "../../../shared/reading-options";
import type { BootstrapData } from "../../../shared/types";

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
export const directionOptions = Object.entries(directionLabels).map(
    ([value, label]) => ({ value, label }),
);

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
        value: "",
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
