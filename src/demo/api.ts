import { createDemoClient } from "./client.js";
import { DemoStore } from "./store.js";

export type {
    FeedInput,
    FeedUpdateInput,
    FolderInput,
    RuleInput,
} from "../client/api/api-contract.js";
export {
    ApiError,
    AUTH_REQUIRED_EVENT,
    appUrl,
    errorMessage,
} from "../client/api/api-contract.js";

export const api = createDemoClient(new DemoStore(), "feedfold-demo.opml");
