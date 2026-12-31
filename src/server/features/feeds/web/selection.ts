import { createHash } from "node:crypto";

// Page analysis and the saved subscription use the same serialized page and selectors.
export function webSelectionId(config: string): string {
    const hash = createHash("sha256").update(config).digest("hex").slice(0, 16);
    return `web-${hash}`;
}
