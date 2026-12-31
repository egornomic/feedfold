import { describe, expect, it } from "vitest";
import {
  parseWebFeedSelectionMessage,
  WEB_FEED_SELECT_MESSAGE,
} from "../../src/client/features/feeds/web-feed-selection.js";

const MESSAGE_TOKEN = "snapshot-message-token";
const CANDIDATE_IDS = new Set(["articles", "releases"]);

describe("web feed selection messages", () => {
  it("accepts selection and clearing only for the current snapshot and its candidates", () => {
    const select = {
      type: WEB_FEED_SELECT_MESSAGE,
      messageToken: MESSAGE_TOKEN,
      candidateId: "articles",
    };
    const parse = (message: unknown) =>
      parseWebFeedSelectionMessage(message, MESSAGE_TOKEN, CANDIDATE_IDS);
    expect(parse(select)).toEqual({ kind: "select", candidateId: "articles" });
    expect(parse({ ...select, candidateId: null })).toEqual({ kind: "select", candidateId: null });
    expect(parse({ ...select, messageToken: "stale-token" })).toBeNull();
    expect(parse({ ...select, candidateId: "products" })).toBeNull();
    expect(parse({ ...select, type: "feedfold:unrelated" })).toBeNull();
  });
});
