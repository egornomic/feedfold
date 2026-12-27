import { describe, expect, it } from "vitest";
import {
  cover,
  openStory,
  pocketPages,
  stories,
  turnPage,
  unreadPages,
} from "../../src/client/features/landing/rain/edition.js";
import { createDemoData } from "../../src/demo/fixtures.js";
import { matchAppRoute } from "../../src/shared/app-routes.js";

describe("The Rain Edition", () => {
  it("links every feature to a working demo destination", () => {
    const articles = createDemoData().articles;
    for (const story of stories) {
      const url = new URL(story.demoPath, "https://feedfold.com/demo/");
      const route = matchAppRoute(url.pathname, url.search, "/demo/");
      expect(route).not.toBeNull();
      if (route?.kind === "article") {
        expect(articles.some((article) => article.id === route.articleId)).toBe(true);
      }
    }
  });

  it("keeps the first six discoveries in order, even after revisiting a story", () => {
    const partial = [7, 0, 3, 7].reduce(openStory, cover);
    expect(pocketPages(partial)).toEqual([7, 0, 3, 1, 2, 4]);
    const full = [5, 2, 10, 9].reduce(openStory, partial);
    expect(pocketPages(full)).toEqual([7, 0, 3, 5, 2, 10]);
    expect(unreadPages(full)).not.toContain(9);
  });

  it("resumes at an unread page and lets the reader go back across the cover", () => {
    const first = turnPage(cover, "next");
    const previous = turnPage(first, "previous");
    expect(previous.page).toBe(stories.length - 1);
    const closed = turnPage(previous, "close");
    expect(closed.page).toBeNull();
    expect(turnPage(closed, "next").page).toBe(1);
  });

  it.each(["close", "next"] as const)(
    "finishes on %s only after the last unique story and lets the reader start over",
    (action) => {
      const edition = unreadPages(cover).reduce(openStory, cover);
      expect(unreadPages(edition)).toEqual([]);
      expect(edition.finished).toBe(false);
      const finished = turnPage(edition, action);
      expect(finished.finished).toBe(true);
      expect(pocketPages(finished)).toEqual(pocketPages(edition));
      expect(turnPage(finished, "next")).toEqual(cover);
    },
  );
});
