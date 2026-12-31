import { describe, expect, it } from "vitest";
import {
  articleLabel,
  sharedListHeading,
} from "../../src/client/features/reader/article/article-format.js";
import { readerArticle } from "../helpers/reader-backlog.js";

describe("article labels", () => {
  const article = readerArticle();

  it("skips a repeated bullet heading only when every preview starts with it", () => {
    const first = { ...article, title: "", summary: "Highlights • A new bridge" };
    const next = { ...first, summary: "Highlights • A second story" };
    expect(sharedListHeading([first, next])).toBe("Highlights • ");
    expect(sharedListHeading([first])).toBe("");
    expect(sharedListHeading([first, { ...next, title: "News" }])).toBe("");
    expect(sharedListHeading([first, { ...next, summary: "Other • Another story" }])).toBe("");
  });

  it.each([
    ["  A padded title  ", "Useful description", "A padded title"],
    [" \t\n", "  Useful description  ", "Useful description"],
    [" \t\n", " \t\n", "Untitled article"],
  ])("labels title %j and summary %j as %j", (title, summary, expected) => {
    expect(articleLabel({ ...article, title, summary })).toBe(expected);
  });
});
