import type { XPostKind } from "../../../shared/x.js";

export function xPostLabel(kind: XPostKind | undefined) {
    if (kind === "reply") {
        return "Reply";
    }
    return kind === "repost" ? "Retweet" : null;
}

export function feedHost(value: string): string {
    return new URL(value).hostname.replace(/^www\./, "");
}
