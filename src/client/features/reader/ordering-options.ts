import { ARTICLE_ORDERINGS, type ArticleOrdering } from "../../../shared/types";

export const orderingLabels: Record<ArticleOrdering, string> = {
    chronological: "Chronological",
    balanced: "Balanced",
};

export const orderingOptions = ARTICLE_ORDERINGS.map((value) => ({
    value,
    label: orderingLabels[value],
}));
export const directionOptions = [
    { value: "newest", label: "Newest first" },
    { value: "oldest", label: "Oldest first" },
];
