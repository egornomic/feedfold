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
