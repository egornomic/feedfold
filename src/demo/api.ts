import { createDemoClient } from "./client.js";
import { DemoStore } from "./store.js";

export const api = createDemoClient(new DemoStore(), "feedfold-demo.opml");
