import { LayoutList, ListTree } from "lucide-react";

export const readingViews = (
    [
        { mode: "magazine", label: "Magazine", icon: LayoutList },
        { mode: "grouped", label: "Grouped", icon: ListTree },
    ] as const
).map((view, index) => ({ ...view, shortcut: String(index + 1) }));
