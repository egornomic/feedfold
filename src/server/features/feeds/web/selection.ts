import { createHash } from "node:crypto";
import { FeedReadError } from "../error.js";

// Page analysis and the saved subscription use the same serialized page and selectors.
export function webSelectionId(config: string): string {
    const hash = createHash("sha256").update(config).digest("hex").slice(0, 16);
    return `web-${hash}`;
}

export function invalidSelection() {
    return new FeedReadError(
        "This page has changed, so the saved selection is no longer valid. Edit the page selection to repair the feed.",
        "selection_broken",
    );
}

export function querySelection(root: ParentNode, selector: string) {
    try {
        return root.querySelectorAll(selector);
    } catch {
        throw invalidSelection();
    }
}
