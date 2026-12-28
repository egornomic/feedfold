import { expect, it } from "vitest";
import {
  cover,
  openStory,
  pocketPages,
  stories,
  turnPage,
} from "../../src/client/features/landing/rain/edition.js";
import { createDemoData } from "../../src/demo/fixtures.js";
import { matchAppRoute } from "../../src/shared/app-routes.js";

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
  expect(turnPage(turnPage(full, "close"), "next").page).toBe(1);
});

it("finishes when closing the last new story and keeps the pocket edition", () => {
  const all = cover.unread.reduce(openStory, cover);
  expect(all.finished).toBe(false);
  const finished = turnPage(all, "close");
  expect(finished.finished).toBe(true);
  expect(pocketPages(finished)).toEqual(pocketPages(all));
  expect(turnPage(finished, "next")).toEqual(cover);
});
