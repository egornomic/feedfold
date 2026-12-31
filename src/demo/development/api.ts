import { api as liveApi } from "../../client/api/api.js";
import { createDemoClient } from "../client.js";
import { DemoStore } from "../store.js";
import { createStressData } from "./fixtures.js";
import { type DataMode, selectedDataMode } from "./modes.js";

export type {
    FeedInput,
    FeedUpdateInput,
    FolderInput,
    RuleInput,
} from "../../client/api/api.js";
export {
    ApiError,
    AUTH_REQUIRED_EVENT,
    appUrl,
    errorMessage,
} from "../../client/api/api.js";

function fixtureApi(mode: DataMode) {
    const now = new Date();
    const store = new DemoStore(now, createStressData(mode, now));
    return createDemoClient(store, "feedfold-stress.opml");
}

const initialMode = selectedDataMode();
export let api = initialMode ? fixtureApi(initialMode) : liveApi;

export function selectDataMode(mode: DataMode | null): void {
    api = mode ? fixtureApi(mode) : liveApi;
    const url = new URL(window.location.href);
    if (mode) {
        url.searchParams.set("data", mode);
    } else {
        url.searchParams.delete("data");
    }
    window.history.replaceState(
        window.history.state,
        "",
        `${url.pathname}${url.search}`,
    );
}
