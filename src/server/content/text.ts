import sanitizeHtml from "sanitize-html";

export function escapeHtml(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}

export function singleLine(value: string | null | undefined): string {
    return (value ?? "").replace(/\s+/g, " ").trim();
}

export function plainText(value: string | null): string {
    if (!value) {
        return "";
    }
    return sanitizeHtml(
        value
            .replace(/<br\b[^>]*>/gi, "\n")
            .replace(/<\/(?:p|div|li|h[1-6]|blockquote|tr)>/gi, "\n\n"),
        { allowedTags: [], allowedAttributes: {} },
    )
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&")
        .replace(/\s+/g, " ")
        .trim();
}

// Serializing moves the nodes out of the fragment. Do this after the last edit.
export function serializeFragment(fragment: DocumentFragment): string {
    const container = fragment.ownerDocument.createElement("div");
    container.append(fragment);
    return container.innerHTML.trim();
}
