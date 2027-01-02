import { type AppRoute, appRouteUrl } from "../../shared/app-routes.js";
import { appBasePath } from "./app-url.js";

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
