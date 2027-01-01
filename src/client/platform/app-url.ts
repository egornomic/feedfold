import { type AppRoute, appRouteUrl } from "../../shared/app-routes.js";
export const appBasePath = import.meta.env?.BASE_URL ?? "/";
const base = appBasePath.replace(/\/$/, "");

export function appUrl(path: string) {
    return base + path;
}

export function routeUrl(route: AppRoute): string {
    const path = appRouteUrl(route, appBasePath);
    if (!import.meta.env.DEV) {
        return path;
    }
    const data = new URLSearchParams(window.location.search).get("data");
    if (!data) {
        return path;
    }
    const url = new URL(path, window.location.origin);
    url.searchParams.set("data", data);
    return `${url.pathname}${url.search}`;
}
