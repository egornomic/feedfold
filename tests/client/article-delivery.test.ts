import { act } from "react";
import { describe, expect, it } from "vitest";
import type { ParsedFeed } from "../../src/server/features/feeds/types.js";
import { completeFeedRefresh } from "../helpers/feeds.js";
import { fetchFrom, serve } from "../helpers/publisher.js";
import { waitFor } from "./react-harness.js";
import { readerFixture } from "./reader-fixture.js";

function parsedArticle(
  externalId: string,
  title: string,
  publishedAt: string,
): ParsedFeed["articles"][number] {
  return {
    externalId,
    title,
    url: null,
    author: null,
    publishedAt,
    summary: `${title} summary`,
    imageUrl: null,
    feedContentHtml: null,
  };
}

function articleHeading(container: HTMLElement): string | null {
  return (
    container
      .querySelector<HTMLElement>(".article-swipe-layer.is-active .article-header h2")
      ?.textContent?.trim() ?? null
  );
}

function nextArticleButton(container: HTMLElement): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('[aria-label="Next article (J)"]');
  if (!button) throw new Error("The article reader did not render its next button");
  return button;
}

function openArticleButton(container: HTMLElement, title: string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>(".article-open-button")].find(
    (candidate) => candidate.textContent?.includes(`Open ${title}`),
  );
  if (!button) throw new Error(`The article list did not render ${title}`);
  return button;
}

function articleSavedButton(container: HTMLElement, title: string): HTMLButtonElement {
  const button = openArticleButton(container, title)
    .closest(".article-list-item")
    ?.querySelector<HTMLButtonElement>(".list-save-button");
  if (!button) throw new Error(`The article list did not render the Saved action for ${title}`);
  return button;
}

function articleTitles(container: HTMLElement): string[] {
  return [
    ...container.querySelectorAll<HTMLElement>(".virtual-article-row .article-list-title"),
  ].map((heading) => heading.textContent?.trim() ?? "");
}

describe("live article delivery", () => {
  it.each([
    ["first", "feed"],
    ["last", "feed"],
    ["first", "full"],
    ["last", "full"],
  ])(
    "keeps the publisher's correction when an older download finishes %s with %s text open",
    async (order, view) => {
      const fixture = readerFixture("/articles/all", 1);
      const { container, database, feed } = fixture;
      const body = () =>
        container.querySelector(".article-swipe-layer.is-active .article-content")?.textContent;
      try {
        if (view === "full") {
          const [story] = database.articles.listArticlePage(1, { state: "all" }).articles;
          if (!story) throw new Error("Missing story");
          database.connection
            .prepare("UPDATE articles SET url = ? WHERE id = ?")
            .run("https://example.test/first", story.id);
          database.extractions.requestExtraction(1, story.id);
          const job = database.extractions.claimExtraction(story.id);
          if (!job) throw new Error("Missing extraction request");
          database.extractions.completeExtraction(job, {
            contentHtml: "<p>Extracted article.</p>",
            contentSource: "article",
            status: "complete",
            error: null,
            imageUrl: null,
          });
        }
        await fixture.mount();
        await waitFor("story list", () => !!container.querySelector(".article-open-button"));
        await act(async () => openArticleButton(container, "Article 1").click());
        await waitFor("original article", () => body()?.includes("Full content 1") === true);
        if (view === "full") {
          await act(async () =>
            container.querySelector<HTMLButtonElement>(".full-content-action")?.click(),
          );
          await waitFor("extracted article", () => body()?.includes("Extracted article.") === true);
        }
        const detail = fixture.hold("article");
        const list = fixture.hold("articles", true);
        await act(async () => fixture.services.database.readers.publish(1));
        await detail.waitForRequest();
        await list.waitForRequest();
        completeFeedRefresh(database, feed.id, {
          httpStatus: 200,
          etag: null,
          parsed: {
            title: feed.title,
            siteUrl: null,
            articles: [
              {
                ...parsedArticle("article-0", "Revised story", new Date().toISOString()),
                feedContentHtml: "<p>Corrected story text.</p>",
              },
            ],
          },
        });
        if (order === "first") await act(async () => detail.release());
        await act(async () => list.release());
        await waitFor("corrected title", () => articleHeading(container) === "Revised story");
        if (order === "last") await act(async () => detail.release());
        await waitFor("corrected body", () => body()?.includes("Corrected story text.") === true);
        expect(articleHeading(container)).toBe("Revised story");
        expect(database.articles.listArticlePage(1, { state: "unread" }).articles).toHaveLength(0);
      } finally {
        await fixture.close();
      }
    },
  );

  it("leaves a new delivery unread when a bulk read is still pending", async () => {
    const fixture = readerFixture("/articles/unread", 3);
    const { container, database, feed } = fixture;
    fixture.dom.window.localStorage.setItem("feedfold-account-local-show-unread-counts", "true");
    try {
      await fixture.mount();
      await waitFor(
        "loaded stories",
        () => container.querySelectorAll(".article-open-button").length === 3,
      );
      const pending = fixture.hold("markRead", true);
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('[aria-label="Mark loaded articles as read"]')
          ?.click();
        // Deliver in the same turn, before the next render can pause the sidebar.
        await pending.waitForRequest();
        completeFeedRefresh(database, feed.id, {
          httpStatus: 200,
          etag: null,
          parsed: {
            title: feed.title,
            siteUrl: null,
            articles: [parsedArticle("late", "Late delivery", "2026-09-24T12:00:00.000Z")],
          },
        });
        fixture.services.database.readers.publish(1);
      });
      await act(async () => pending.release());
      await waitFor(
        "late delivery",
        () => !!container.querySelector('[aria-label="Mark Late delivery as read"]'),
      );
      expect(articleTitles(container)).toEqual([
        "Article 1",
        "Article 2",
        "Article 3",
        "Late delivery",
      ]);
      await waitFor(
        "one remaining unread story in the sidebar",
        () => container.querySelector(".feed-nav-item .nav-count")?.getAttribute("title") === "1",
      );
      expect(
        database.articles.listArticlePage(1, { state: "unread" }).articles.map((row) => row.title),
      ).toEqual(["Late delivery"]);
    } finally {
      await fixture.close();
    }
  });

  it("keeps the last save and read choices when shortcuts overlap a slow save", async () => {
    const fixture = readerFixture("/articles/all", 1);
    const { container, database, dom } = fixture;
    database.settings.updateSettings(1, { singleKeyShortcuts: true });
    const key = (key: string) =>
      dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key, bubbles: true }));
    try {
      await fixture.mount();
      await waitFor("initial story", () => !!container.querySelector(".article-open-button"));
      await act(async () => openArticleButton(container, "Article 1").click());
      await waitFor(
        "opened story",
        () =>
          database.bootstrap.getBootstrap(1).counts.unread === 0 &&
          !!container.querySelector(".save-state-action"),
      );
      const save = fixture.hold("updateArticleState");
      await act(async () => key("s"));
      await save.waitForRequest();
      expect(database.bootstrap.getBootstrap(1).counts.saved).toBe(1);
      await act(async () => {
        key("u");
        key("s");
        save.release();
      });
      await waitFor("both edits", () => {
        const { unread, saved } = database.bootstrap.getBootstrap(1).counts;
        return unread === 1 && saved === 0;
      });
      expect(container.querySelector('[aria-label="Save article (S)"]')).not.toBeNull();
      expect(container.querySelector('[aria-label="Mark as read (U)"]')).not.toBeNull();
      expect(articleHeading(container)).toBe("Article 1");
    } finally {
      await fixture.close();
    }
  });

  it("shows a newer removal from Saved while an earlier save is still returning", async () => {
    const fixture = readerFixture("/articles/unread", 1);
    const { container, database } = fixture;
    const save = () => container.querySelector<HTMLButtonElement>(".save-state-action");
    try {
      const [story] = database.articles.listArticlePage(1, { state: "all" }).articles;
      if (!story) throw new Error("Missing story");
      await fixture.mount();
      await waitFor("story list", () => !!container.querySelector(".article-open-button"));
      await act(async () => openArticleButton(container, story.title).click());
      await waitFor(
        "read story",
        () => !!save() && container.textContent.includes("Full content 1"),
      );
      const pending = fixture.hold("updateArticleState");
      await act(async () => save()?.click());
      await pending.waitForRequest();
      await waitFor("saved story", () => save()?.ariaPressed === "true");
      expect(database.articles.getArticle(1, story.id)?.isSaved).toBe(true);

      database.articles.updateArticleState(1, story.id, { isSaved: false });
      await act(async () => fixture.services.database.readers.publish(1));
      await act(async () => pending.release());
      await waitFor("remote removal", () => save()?.ariaPressed === "false");
      expect(database.articles.getArticle(1, story.id)?.isSaved).toBe(false);
    } finally {
      await fixture.close();
    }
  });

  it("keeps a remote save when a new story changes the grouped headlines", async () => {
    const fixture = readerFixture("/articles/all", 3);
    const { container, database, feed } = fixture;
    const headlines = () =>
      [...container.querySelectorAll(".mode-grouped .article-list-title")].map((row) =>
        row.textContent?.trim(),
      );
    try {
      await fixture.mount();
      await waitFor(
        "initial stories",
        () => container.querySelectorAll(".article-open-button").length === 3,
      );
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[aria-label="Grouped view"]')?.click(),
      );
      await waitFor("first pair", () => headlines().length === 2);
      expect(headlines()).toEqual(["Article 1", "Article 2"]);

      const [first] = database.articles.listArticlePage(1, { state: "all" }).articles;
      if (!first) throw new Error("Missing first story");
      database.articles.updateArticleState(1, first.id, { isSaved: true });
      completeFeedRefresh(database, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: feed.title,
          siteUrl: null,
          articles: [parsedArticle("new", "New story", "2026-09-23T12:00:00.000Z")],
        },
      });
      await act(async () => fixture.services.database.readers.publish(1));
      await waitFor("updated headlines", () => headlines()[0] === "New story");
      expect(headlines()).toEqual(["New story", "Article 1"]);
      expect(articleSavedButton(container, "Article 1").getAttribute("aria-pressed")).toBe("true");
    } finally {
      await fixture.close();
    }
  });

  it("appends a manual refresh to the reading queue without moving the open article", async () => {
    const origin = await serve((_request, response) =>
      response
        .writeHead(200, { "Content-Type": "application/rss+xml" })
        .end(`<rss version="2.0"><channel>
        <title>Reading queue</title><link>https://example.test/</link>
        <item><guid>new</guid><title>Breaking news</title>
          <pubDate>${new Date().toUTCString()}</pubDate></item>
      </channel></rss>`),
    );
    const fixture = readerFixture("/articles/unread", 2, fetchFrom(origin));
    const { container, database, dom } = fixture;
    try {
      await fixture.mount();
      await waitFor("two unread stories", () => articleTitles(container).length === 2);
      await act(async () => openArticleButton(container, "Article 1").click());
      await waitFor("first story", () => articleHeading(container) === "Article 1");
      await act(async () => nextArticleButton(container).click());
      await waitFor("end of queue", () => database.bootstrap.getBootstrap(1).counts.unread === 0);
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[aria-label="Refresh this view (R)"]')?.click(),
      );
      await act(async () => {
        await fixture.services.refreshService.waitForIdle();
      });
      expect(database.feeds.getFeed(1, fixture.feed.id)).toMatchObject({
        lastError: null,
        lastHttpStatus: 200,
        totalCount: 3,
      });
      await waitFor("successful refresh", () =>
        dom.window.document.body.textContent.includes("Feed refreshed"),
      );
      expect(articleHeading(container)).toBe("Article 2");
      const [delivery] = database.articles.listArticlePage(1, { state: "unread" }).articles;
      expect(delivery?.title).toBe("Breaking news");
      await act(async () => nextArticleButton(container).click());
      await waitFor("delivered story", () => articleHeading(container) === "Breaking news");
      expect(dom.window.location.pathname).toBe(`/articles/${delivery?.id}`);
    } finally {
      await fixture.close();
    }
  });

  it("merges a remote unread choice with a local save made during a slow list download", async () => {
    const fixture = readerFixture("/articles/all", 1);
    const { container, database, dom } = fixture;
    const [story] = database.articles.listArticlePage(1, { state: "all" }).articles;
    if (!story) throw new Error("Missing story");
    const saved = () => articleSavedButton(container, story.title);
    const online = () => dom.window.dispatchEvent(new dom.window.Event("online"));
    try {
      database.articles.updateArticleState(1, story.id, { isSaved: true, isRead: true });
      await fixture.mount();
      await waitFor("saved story", () => articleTitles(container).length === 1);
      expect(saved().ariaPressed).toBe("true");
      database.articles.updateArticleState(1, story.id, { isSaved: false });
      await act(async () => online());
      await waitFor("remote removal", () => saved().ariaPressed === "false");

      database.articles.updateArticleState(1, story.id, { isRead: false });
      const list = fixture.hold("articles");
      await act(async () => online());
      await list.waitForRequest();
      expect(container.querySelector('[aria-label="Mark Article 1 as read"]')).toBeNull();
      await act(async () => saved().click());
      await waitFor(
        "local save",
        () => database.articles.getArticle(1, story.id)?.isSaved === true,
      );
      await act(async () => list.release());
      await waitFor(
        "remote unread choice",
        () => !!container.querySelector('[aria-label="Mark Article 1 as read"]'),
      );
      expect(saved().ariaPressed).toBe("true");
      expect(database.articles.getArticle(1, story.id)).toMatchObject({
        isSaved: true,
        isRead: false,
      });
    } finally {
      await fixture.close();
    }
  });

  it("blocks stale list actions during a slow navigation and keeps the latest destination", async () => {
    const fixture = readerFixture("/articles/unread", 2);
    const { database, container } = fixture;
    const navigationButton = (label: string) => {
      const button = [...container.querySelectorAll<HTMLButtonElement>(".nav-item")].find(
        (candidate) =>
          [...candidate.querySelectorAll("span")].some((span) => span.textContent === label),
      );
      if (!button) throw new Error(`Missing navigation destination: ${label}`);
      return button;
    };
    const workspace = () => container.querySelector(".reading-workspace");
    const title = () => container.querySelector("h1")?.textContent;
    try {
      const [first] = database.articles.listArticlePage(1, { state: "all" }).articles;
      if (!first) throw new Error("Missing story");
      database.articles.updateArticleState(1, first.id, { isSaved: true });
      database.feeds.createFeed(1, {
        title: "Other stories",
        feedUrl: "https://example.test/other.xml",
        paused: true,
      });
      await fixture.mount();
      await waitFor("initial stories", () => articleTitles(container).length === 2);

      const saved = fixture.hold("articles");
      await act(async () => navigationButton("Saved").click());
      await saved.waitForRequest();
      expect(navigationButton("Saved").getAttribute("aria-current")).toBe("page");
      expect(workspace()?.hasAttribute("inert")).toBe(true);
      expect(articleTitles(container)).toEqual(["Article 1", "Article 2"]);
      await waitFor(
        "loading feedback",
        () => !!container.querySelector('[aria-label="Loading articles"]'),
      );
      expect(title()).toBe("Saved");
      expect(articleTitles(container)).toEqual([]);
      await act(async () => saved.release());
      await waitFor("saved stories", () => articleTitles(container).length === 1);
      expect(articleTitles(container)).toEqual(["Article 1"]);
      expect(workspace()?.hasAttribute("inert")).toBe(false);

      const slow = fixture.hold("articles");
      await act(async () => navigationButton("Other stories").click());
      await slow.waitForRequest();
      const latest = fixture.hold("articles");
      await act(async () => navigationButton("Reading queue").click());
      await latest.waitForRequest();
      await act(async () => latest.release());
      await waitFor(
        "newer selection",
        () => title() === "Reading queue" && articleTitles(container).length === 2,
      );
      await act(async () => slow.release());
      expect(title()).toBe("Reading queue");
      expect(articleTitles(container)).toEqual(["Article 1", "Article 2"]);
      expect(workspace()?.getAttribute("aria-busy")).toBe("false");
    } finally {
      await fixture.close();
    }
  });
});
