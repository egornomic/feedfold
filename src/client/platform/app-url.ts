export const appBasePath = import.meta.env?.BASE_URL ?? "/";
const base = appBasePath.replace(/\/$/, "");

export function appUrl(path: string) {
    return base + path;
}
