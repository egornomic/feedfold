import { appUrl } from "../../api/api-contract";

const demo = document.querySelector<HTMLMetaElement>(
    'meta[name="feedfold-demo"]',
)?.content;

export function demoLink(path = "") {
    if (import.meta.env.DEV) {
        return appUrl(`/${path}${path.includes("?") ? "&" : "?"}data=demo`);
    }
    return demo ? appUrl(demo + path) : undefined;
}
