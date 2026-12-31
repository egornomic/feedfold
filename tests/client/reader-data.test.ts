import { act, createElement } from "react";
import { describe, expect, it } from "vitest";
import type { ArticleStateChange } from "../../src/client/api/query.js";
import { completeFeedRefresh } from "../helpers/feeds.js";
import { saveSummary } from "../helpers/prompts.js";
import { seedCommitGroups } from "../helpers/reader-backlog.js";
import { waitFor } from "./react-harness.js";
import { readerFixture } from "./reader-fixture.js";

async function dataFixture(count = 1) {
  const fixture: ReturnType<typeof readerFixture> = readerFixture("/articles/all", count);
  const { QueryClientProvider, useInfiniteQuery, useIsMutating } = await import(
    "@tanstack/react-query"
  );
  const queries = await import("../../src/client/api/query.js");
  const { useReaderData } = await import("../../src/client/features/reader/reader-data.js");
  const client = queries.createQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retryDelay: 5 } });
  let current: ReturnType<typeof useReaderData> | undefined;
  let titles: string[] = [];
  // biome-ignore lint/correctness/noComponentHookFactories: Each fixture mounts its own component once.
  function Harness() {
    current = useReaderData();
    const pending = useIsMutating({ mutationKey: queries.counterMutationKey });
    const articles = useInfiniteQuery({
      ...queries.articlePagesQuery({ state: "all", limit: 100 }),
      enabled: pending === 0,
    });
    titles =
      articles.data?.pages.flatMap((page) => page.articles.map((article) => article.title)) ?? [];
    return null;
  }
  return {
    ...fixture,
    client,
    queries,
    get current() {
      if (!current) throw new Error("Reader has not mounted");
      return current;
    },
    get titles() {
      return titles;
    },
    mount: () =>
      fixture.mount(createElement(QueryClientProvider, { client }, createElement(Harness))),
    deliver(title: string) {
      completeFeedRefresh(fixture.database.feeds, fixture.feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: fixture.feed.title,
          siteUrl: null,
          articles: [
            {
              externalId: title,
              title,
              url: null,
              author: null,
              publishedAt: new Date().toISOString(),
              summary: title,
              imageUrl: null,
              feedContentHtml: null,
            },
          ],
        },
      });
      fixture.services.refreshService.notifyDataChanged(1);
    },
    async close() {
      await fixture.close();
      client.clear();
    },
  };
}

describe("reader query coordination", () => {
  it.each([2, 3, 5])(
    "loads a complete %i-commit group and leaves the next group on its own page",
    async (size) => {
      const fixture = await dataFixture(0);
      const { client, database, queries } = fixture;
      try {
        const feed = seedCommitGroups(database, [size, 2, 2]);
        const { pages } = await client.fetchInfiniteQuery({
          ...queries.articlePagesQuery({ state: "unread", feedId: feed.id, limit: 2 }),
          pages: 2,
        });
        expect(pages.map((page) => page.articles.length)).toEqual([size, 2]);
        expect(pages[1]?.articles[0]?.title).toBe(`Changes 000${size}`);
        expect(pages[1]?.nextCursor).toBeTruthy();
      } finally {
        await fixture.close();
      }
    },
  );

  it("keeps the whole preceding group reachable after reloading a linked article", async () => {
    const fixture = await dataFixture(0);
    const { client, database, queries } = fixture;
    try {
      const feed = seedCommitGroups(database, [3, 2, 2]);
      const list = { state: "unread", feedId: feed.id } as const;
      const { articles } = database.articles.listArticlePage(1, list);
      const anchor = articles[3];
      if (!anchor) throw new Error("Missing first commit of the second project");
      const { pages } = await client.fetchInfiniteQuery(
        queries.articlePagesQuery({ ...list, limit: 4, anchorId: anchor.id }),
      );
      expect(pages[0]?.articles.map((row) => row.title)).toEqual(
        articles.slice(0, 5).map((row) => row.title),
      );
      expect(pages[0]?.anchorIndex).toBe(3);
    } finally {
      await fixture.close();
    }
  });

  it("still picks up changes to a previous feed after clearing a saved summary", async () => {
    const fixture = await dataFixture();
    const { client, database, feed, queries } = fixture;
    try {
      const [story] = database.articles.listArticlePage(1, { state: "all" }).articles;
      if (!story) throw new Error("Missing story");
      saveSummary(database, 1, story.id);
      const detail = queries.articleQuery(story.id);
      const list = queries.articlePagesQuery({
        state: "all",
        feedId: feed.id,
      });
      expect((await client.fetchQuery(detail)).aiSummary?.text).toBe("Saved summary");
      expect((await client.fetchInfiniteQuery(list)).pages[0]?.articles).toHaveLength(1);

      fixture.deliver("Another article");
      database.articles.updateArticleState(1, story.id, { isSaved: true });
      database.settings.updateSettings(1, { summaryPrompt: "Pick the main claim." });
      await queries.invalidateReader(client);
      queries.invalidateArticleSummaries(client, new Set([null]));

      const updated = await client.fetchQuery(detail);
      const returned = await client.fetchInfiniteQuery(list);
      expect(updated).toMatchObject({ isSaved: true, aiSummary: null });
      expect(returned.pages[0]?.articles.map((item) => item.title)).toContain("Another article");
    } finally {
      await fixture.close();
    }
  });

  it("drops the old summary but keeps a newer save when prompt settings interrupt a download", async () => {
    const fixture = await dataFixture();
    const { client, database, queries } = fixture;
    const { QueryObserver } = await import("@tanstack/react-query");
    const [story] = database.articles.listArticlePage(1, { state: "all" }).articles;
    if (!story) throw new Error("Missing story");
    saveSummary(database, 1, story.id);
    const detail = new QueryObserver(client, queries.articleQuery(story.id));
    const unsubscribe = detail.subscribe(() => {});
    try {
      await waitFor("initial summary", () => !!detail.getCurrentResult().data?.aiSummary);
      const slow = fixture.hold("article");
      const stale = detail.refetch();
      await waitFor("old detail response", () => slow.held === 1);
      database.settings.updateSettings(1, { summaryPrompt: "Summarize the evidence." });
      database.articles.updateArticleState(1, story.id, { isSaved: true });
      slow.release();
      queries.invalidateArticleSummaries(client, new Set([null]));
      await stale;
      await waitFor("newer save", () => detail.getCurrentResult().data?.isSaved === true);
      const current = detail.getCurrentResult().data;
      if (!current) throw new Error("Missing saved article");
      expect(queries.articleStates(client).current(current)).toMatchObject({
        isSaved: true,
        aiSummary: null,
      });
    } finally {
      unsubscribe();
      await fixture.close();
    }
  });

  it("keeps a newer save when an older list arrives after the full story", async () => {
    const fixture = await dataFixture();
    const { client, database, queries } = fixture;
    const slow = fixture.hold("articles");
    try {
      const [story] = database.articles.listArticlePage(1, { state: "all" }).articles;
      if (!story) throw new Error("Missing story");
      const list = client.fetchInfiniteQuery(queries.articlePagesQuery({ state: "all" }));
      await waitFor("older list response", () => slow.held === 1);
      database.articles.updateArticleState(1, story.id, { isSaved: true });
      const detail = await client.fetchQuery(queries.articleQuery(story.id));
      expect(detail.isSaved).toBe(true);
      slow.release();

      const [row] = (await list).pages[0]?.articles ?? [];
      if (!row) throw new Error("Missing list article");
      const flags = queries.articleStates(client);
      expect(flags.current(row).isSaved).toBe(true);
      expect(flags.current(detail).isSaved).toBe(true);
    } finally {
      slow.release();
      await fixture.close();
    }
  });

  it("keeps a save in other collections and the prepared story when a feed expires", async () => {
    const fixture = await dataFixture();
    const { client, queries, feed } = fixture;
    const { api } = await import("../../src/client/api/api.js");
    try {
      await fixture.mount();
      await waitFor("initial list", () => fixture.titles.length === 1);
      const all = queries.articlePagesQuery({ state: "all", limit: 100 });
      const list = queries.articlePagesQuery({ state: "all", feedId: feed.id });
      const story = (await client.fetchInfiniteQuery(list)).pages[0]?.articles[0];
      if (!story) throw new Error("Missing feed article");
      const detail = queries.articleQuery(story.id);
      await client.fetchQuery(detail);
      await act(async () => {
        await fixture.current.data.runCounterMutation(
          [story],
          () => api.updateArticleState(story.id, { isSaved: true }),
          { isSaved: true },
        );
      });
      client.removeQueries({ queryKey: list.queryKey, exact: true });
      await new Promise((resolve) => setTimeout(resolve, 0));

      const flags = queries.articleStates(client);
      const returned = await client.fetchInfiniteQuery(all);
      expect(returned.pages[0]?.articles.map(flags.current)[0]?.isSaved).toBe(true);
      expect(flags.current(await client.fetchQuery(detail)).isSaved).toBe(true);
    } finally {
      await fixture.close();
    }
  });

  it.each(["arrives", "is cancelled"])(
    "keeps changes to earlier articles when the next page %s",
    async (outcome) => {
      const fixture = await dataFixture(3);
      const { InfiniteQueryObserver } = await import("@tanstack/react-query");
      const pages = new InfiniteQueryObserver(
        fixture.client,
        fixture.queries.articlePagesQuery({ state: "all", limit: 2 }),
      );
      try {
        const first = (await pages.refetch()).data?.pages[0]?.articles[0];
        if (!first) throw new Error("Missing first article");
        const delivery = fixture.hold("articles");
        const next = pages.fetchNextPage();
        await waitFor("next page request", () => delivery.held > 0);
        const change = { isRead: true, isSaved: true };
        fixture.database.articles.updateArticleState(1, first.id, change);
        const flags = fixture.queries.articleStates(fixture.client);
        flags.change([{ id: first.id, ...change }]);
        if (outcome === "is cancelled") {
          await fixture.client.cancelQueries({ queryKey: fixture.queries.readerKeys.lists });
        }
        delivery.release();
        const articles = (await next).data?.pages.flatMap((page) => page.articles);
        expect(articles).toHaveLength(outcome === "arrives" ? 3 : 2);
        expect(articles?.map(flags.current)[0]).toMatchObject({ id: first.id, ...change });

        fixture.database.articles.updateArticleState(1, first.id, { isSaved: false });
        const refreshed = await pages.refetch();
        expect(refreshed.data?.pages[0]?.articles[0]).toMatchObject({
          id: first.id,
          isSaved: false,
          isRead: true,
        });
      } finally {
        pages.destroy();
        await fixture.close();
      }
    },
  );

  it("keeps a pending save and a later read when the same story moves to the next page", async () => {
    const fixture = await dataFixture(4);
    const { client, queries, database } = fixture;
    const { InfiniteQueryObserver } = await import("@tanstack/react-query");
    const { api } = await import("../../src/client/api/api.js");
    const list = new InfiniteQueryObserver(
      client,
      queries.articlePagesQuery({ state: "all", limit: 2 }),
    );
    try {
      await fixture.mount();
      await waitFor("initial list", () => fixture.titles.length === 4);
      const initial = (await list.refetch()).data?.pages[0]?.articles;
      const story = initial?.[1];
      if (!story) throw new Error("Missing last visible article");
      client.setQueryData(queries.readerKeys.queue, initial);
      await act(async () => fixture.deliver("Breaking news"));
      await waitFor("new arrival", () => fixture.titles.length === 5);
      await list.refetch();

      const change = (state: ArticleStateChange) =>
        fixture.current.data.runCounterMutation(
          [story],
          () => api.updateArticleState(story.id, state),
          state,
        );
      const save = fixture.hold("updateArticleState", true);
      let saved: Promise<unknown> | undefined;
      await act(async () => {
        saved = change({ isSaved: true });
      });
      await waitFor("pending save", () => save.held === 1);
      const delivery = fixture.hold("articles");
      const next = list.fetchNextPage();
      await waitFor("delayed page", () => delivery.held === 1);
      await act(async () => {
        save.release();
        await saved;
        await change({ isRead: true });
      });
      delivery.release();
      const expected = { id: story.id, isRead: true, isSaved: true };
      expect(database.articles.getArticle(1, story.id)).toMatchObject(expected);
      expect(
        (await next).data?.pages[1]?.articles.map(queries.articleStates(client).current)[0],
      ).toMatchObject(expected);
    } finally {
      list.destroy();
      await fixture.close();
    }
  });

  it("shows a remote save immediately and replaces a story read elsewhere in Unread", async () => {
    const fixture = await dataFixture(3);
    const { client, database, queries } = fixture;
    const { InfiniteQueryObserver } = await import("@tanstack/react-query");
    const list = new InfiniteQueryObserver(
      client,
      queries.articlePagesQuery({ state: "unread", limit: 2 }),
    );
    const unsubscribe = list.subscribe(() => {});
    try {
      const visible = () =>
        list
          .getCurrentResult()
          .data?.pages[0]?.articles.map(queries.articleStates(client).current) ?? [];
      await waitFor("first two unread stories", () => visible().length === 2);
      const first = visible()[0];
      if (!first) throw new Error("Missing first story");
      const remoteEdit = (state: ArticleStateChange) => {
        database.articles.updateArticleState(1, first.id, state);
        return queries.invalidateReader(client, { id: first.id, state });
      };
      const delivery = fixture.hold("articles");
      const saved = remoteEdit({ isSaved: true });
      await waitFor(
        "saved flag while list downloads are delayed",
        () => visible()[0]?.isSaved === true,
      );
      delivery.release();
      await saved;
      await remoteEdit({ isRead: true });
      expect(visible().map((article) => article.title)).toEqual(["Article 2", "Article 3"]);
    } finally {
      unsubscribe();
      await fixture.close();
    }
  });

  it.each([false, true])(
    "reconciles deliveries and reconnects, including during startup (%s)",
    async (duringStartup) => {
      const fixture = await dataFixture();
      const snapshot = duringStartup ? fixture.hold("bootstrap") : null;
      try {
        await fixture.mount();
        if (!duringStartup)
          await waitFor("initial snapshot", () => !!fixture.current.bootstrap.data);
        else await waitFor("pending snapshot", () => !!snapshot?.held);
        fixture.database.folders.createFolder(1, { name: "Another client" });
        await act(async () => fixture.services.refreshService.notifyDataChanged(1));
        await act(async () => snapshot?.release());
        await waitFor(
          "new folder",
          () =>
            fixture.current.bootstrap.data?.folders.some(
              (folder) => folder.name === "Another client",
            ) === true,
        );
        fixture.database.folders.createFolder(1, { name: "While disconnected" });
        await act(async () =>
          fixture.dom.window.dispatchEvent(new fixture.dom.window.Event("online")),
        );
        await waitFor(
          "reconnected snapshot",
          () => fixture.current.bootstrap.data?.folders.length === 2,
        );
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(["feed", "folder"] as const)(
    "reapplies folder rules and counts when moving a %s",
    async (kind) => {
      const fixture = await dataFixture();
      const source = fixture.database.folders.createFolder(1, { name: "Source" });
      const destination = fixture.database.folders.createFolder(1, { name: "Destination" });
      fixture.database.feeds.updateFeed(1, fixture.feed.id, { folderId: source.id });
      const rule = fixture.database.rules.createRule(1, {
        name: "Hidden in destination",
        folderId: destination.id,
        conditions: [{ field: "title", pattern: "Article" }],
        conditionOperator: "and",
        action: "hide",
      });
      try {
        await fixture.mount();
        await waitFor("initial article", () => fixture.titles.length === 1);
        expect(
          fixture.current.rules.data?.find((candidate) => candidate.id === rule.id)?.matchedCount,
        ).toBe(0);
        await act(async () => {
          if (kind === "feed")
            await fixture.current.data.updateFeed(fixture.feed.id, { folderId: destination.id });
          else await fixture.current.data.updateFolder(source.id, { parentId: destination.id });
        });
        await waitFor("hidden article", () => fixture.titles.length === 0);
        expect(fixture.current.bootstrap.data?.counts.unread).toBe(0);
        expect(
          fixture.current.rules.data?.find((candidate) => candidate.id === rule.id)?.matchedCount,
        ).toBe(1);
      } finally {
        await fixture.close();
      }
    },
  );

  it("updates every unread count and rule match after delivery, and retries a failed snapshot", async () => {
    const fixture = await dataFixture(0);
    const folder = fixture.database.folders.createFolder(1, { name: "Live" });
    fixture.database.feeds.updateFeed(1, fixture.feed.id, { folderId: folder.id });
    const rule = fixture.database.rules.createRule(1, {
      name: "Delivered",
      conditions: [{ field: "title", pattern: "Delivered" }],
      conditionOperator: "and",
      action: "keep",
    });
    try {
      await fixture.mount();
      await waitFor("empty snapshot", () => !!fixture.current.bootstrap.data);
      expect(fixture.current.bootstrap.data?.counts.unread).toBe(0);
      const snapshot = fixture.hold("bootstrap");
      await act(async () => fixture.deliver("Delivered while reading"));
      await waitFor("held snapshot", () => snapshot.held > 0);
      await act(async () => snapshot.fail());
      await waitFor("retried delivery", () => fixture.current.bootstrap.data?.counts.unread === 1);
      expect(fixture.titles).toEqual(["Delivered while reading"]);
      expect(fixture.current.bootstrap.data?.feeds[0]?.unreadCount).toBe(1);
      expect(fixture.current.bootstrap.data?.folders[0]?.unreadCount).toBe(1);
      expect(
        fixture.current.rules.data?.find((candidate) => candidate.id === rule.id)?.matchedCount,
      ).toBe(1);
    } finally {
      await fixture.close();
    }
  });

  it("does not let an overlapping snapshot undo immediate read feedback", async () => {
    const fixture = await dataFixture();
    try {
      await fixture.mount();
      await waitFor(
        "initial unread count",
        () => fixture.current.bootstrap.data?.counts.unread === 1,
      );
      const snapshot = fixture.hold("bootstrap");
      await act(async () => fixture.deliver("New delivery"));
      await waitFor("old snapshot", () => snapshot.held > 0);
      const article = fixture.database.articles
        .listArticlePage(1, { state: "all" })
        .articles.find((article) => article.title === "Article 1");
      if (!article) throw new Error("Missing initial article");
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let mutation: Promise<void> | undefined;
      await act(async () => {
        mutation = fixture.current.data.runCounterMutation(
          [article],
          async () => {
            await gate;
            await fixture.application.invoke({
              operation: "updateArticleState",
              payload: { id: article.id, state: { isRead: true } },
            });
          },
          { isRead: true },
        );
      });
      await waitFor("optimistic count", () => fixture.current.bootstrap.data?.counts.unread === 0);
      await act(async () => snapshot.release());
      expect(
        fixture.client.getQueryData(fixture.queries.bootstrapQuery().queryKey)?.counts.unread,
      ).toBe(0);
      await act(async () => {
        release();
        await mutation;
      });
      await waitFor(
        "reconciled unread count",
        () => fixture.current.bootstrap.data?.counts.unread === 1,
      );
      expect(fixture.current.bootstrap.data?.feeds[0]?.unreadCount).toBe(1);
    } finally {
      await fixture.close();
    }
  });

  it("waits for a fresh snapshot before reporting refresh complete during a read mutation", async () => {
    const fixture = await dataFixture();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let mutation: Promise<void> | undefined;
    try {
      await fixture.mount();
      await waitFor("initial snapshot", () => !!fixture.current.bootstrap.data);
      await act(async () => {
        mutation = fixture.current.data.runCounterMutation([], () => gate, { isRead: true });
      });
      await waitFor(
        "pending read",
        () => fixture.client.isMutating({ mutationKey: fixture.queries.counterMutationKey }) === 1,
      );
      let settled = false;
      await act(async () => {
        const refresh = await fixture.current.data.beginRefresh([fixture.feed.id]);
        void refresh.settled.then(() => {
          settled = true;
        });
      });
      expect(settled).toBe(false);
      const snapshot = fixture.hold("bootstrap");
      await act(async () => {
        release();
        await mutation;
      });
      await waitFor("fresh snapshot request", () => snapshot.held > 0);
      expect(settled).toBe(false);
      await act(async () => snapshot.release());
      await waitFor("confirmed refresh completion", () => settled);
    } finally {
      release();
      await mutation;
      await fixture.close();
    }
  });

  it("checks the feed after queued article changes before reporting the refresh result", async () => {
    const fixture = await dataFixture();
    const { client, database, feed } = fixture;
    const { api } = await import("../../src/client/api/api.js");
    const pending = fixture.hold("updateArticleState");
    let changes: Promise<unknown> | undefined;
    try {
      await fixture.mount();
      await waitFor(
        "initial data",
        () => fixture.titles.length === 1 && !!fixture.current.bootstrap.data,
      );
      const [article] = database.articles.listArticlePage(1, { state: "all" }).articles;
      if (!article) throw new Error("Missing first story");
      const update = (change: ArticleStateChange) =>
        fixture.current.data.runCounterMutation(
          [article],
          () => api.updateArticleState(article.id, change),
          change,
        );
      await act(async () => {
        changes = Promise.all([update({ isSaved: true }), update({ isRead: true })]);
      });
      await waitFor("pending changes", () => pending.held === 1 && client.isMutating() === 2);
      const refresh = await act(async () => fixture.current.data.beginRefresh([feed.id]));
      await act(async () => fixture.services.refreshService.waitForIdle());
      await act(async () => fixture.deliver("Delivered after refresh"));
      await act(async () => {
        pending.release();
        await changes;
      });
      await expect(refresh.settled).resolves.toEqual({ kind: "finished", refreshed: 1, total: 1 });
      await waitFor("updated feed", () => fixture.titles.includes("Delivered after refresh"));
    } finally {
      pending.release();
      await changes;
      await fixture.close();
    }
  });

  it("releases the reader if the refresh was accepted but its result cannot be confirmed", async () => {
    const fixture = await dataFixture();
    try {
      await fixture.mount();
      await waitFor("initial snapshot", () => !!fixture.current.bootstrap.data);
      const reply = fixture.hold("refresh");
      const refresh = fixture.current.data.beginRefresh([fixture.feed.id]);
      await waitFor("accepted request", () => reply.held > 0);
      await act(async () => fixture.services.refreshService.waitForIdle());
      fixture.database.connection.exec("ALTER TABLE folders RENAME TO unavailable_folders");
      try {
        await act(async () => {
          reply.release();
          const { result, settled } = await refresh;
          expect(result.requested).toBe(1);
          await expect(settled).resolves.toEqual({ kind: "unconfirmed" });
        });
        expect(fixture.titles).toEqual(["Article 1"]);
      } finally {
        fixture.database.connection.exec("ALTER TABLE unavailable_folders RENAME TO folders");
      }
      await act(async () => fixture.current.data.reload());
      await waitFor("recovery", () => fixture.current.bootstrap.isSuccess);
    } finally {
      await fixture.close();
    }
  });

  it("counts only feeds that actually refreshed and leaves paused feeds alone", async () => {
    const fixture = await dataFixture();
    const { database, feed } = fixture;
    const deferred = database.feeds.createFeed(1, {
      title: "Publisher asked to wait",
      feedUrl: "https://example.test/deferred.xml",
    });
    database.feeds.createFeed(1, {
      title: "Paused",
      feedUrl: "https://example.test/paused.xml",
      paused: true,
    });
    database.connection
      .prepare("UPDATE feed_sources SET publisher_not_before = ?")
      .run(new Date(Date.now() + 60_000).toISOString());
    try {
      await fixture.mount();
      await waitFor("initial snapshot", () => !!fixture.current.bootstrap.data);
      const reply = fixture.hold("refresh");
      const refresh = fixture.current.data.beginRefresh();
      await waitFor("accepted request", () => reply.held > 0);
      await act(async () => fixture.deliver("Delivered story"));
      await act(async () => {
        reply.release();
        const { result, settled } = await refresh;
        expect(result.refreshingFeedIds).toEqual([feed.id, deferred.id]);
        await expect(settled).resolves.toEqual({ kind: "finished", refreshed: 1, total: 2 });
      });
      await waitFor("new story", () => fixture.titles.includes("Delivered story"));
    } finally {
      await fixture.close();
    }
  });

  it("reports a rejected refresh without discarding the readable snapshot", async () => {
    const fixture = await dataFixture();
    try {
      await fixture.mount();
      await waitFor("initial snapshot", () => !!fixture.current.bootstrap.data);
      fixture.database.connection.exec("ALTER TABLE feeds RENAME TO unavailable_feeds");
      await act(async () => {
        await expect(fixture.current.data.beginRefresh([fixture.feed.id])).rejects.toThrow(
          "no such table: feeds",
        );
      });
      expect(fixture.current.bootstrap.data?.counts.unread).toBe(1);
      expect(fixture.titles).toEqual(["Article 1"]);
    } finally {
      fixture.database.connection.exec("ALTER TABLE unavailable_feeds RENAME TO feeds");
      await fixture.close();
    }
  });

  it("keeps saved settings when an older delivery response arrives", async () => {
    const fixture = await dataFixture();
    try {
      await fixture.mount();
      await waitFor("initial settings", () => !!fixture.current.bootstrap.data);
      const snapshot = fixture.hold("bootstrap");
      await act(async () => fixture.services.refreshService.notifyDataChanged(1));
      await waitFor("old settings", () => snapshot.held > 0);
      const settings = fixture.database.settings.updateSettings(1, { singleKeyShortcuts: false });
      await act(async () =>
        fixture.current.data.mutateBootstrap((current) => ({ ...current, settings })),
      );
      await waitFor(
        "saved settings",
        () => fixture.current.bootstrap.data?.settings.singleKeyShortcuts === false,
      );
      await act(async () => snapshot.release());
      expect(
        fixture.client.getQueryData(fixture.queries.bootstrapQuery().queryKey)?.settings
          .singleKeyShortcuts,
      ).toBe(false);
      await act(async () => fixture.current.data.loadBootstrap());
      expect(fixture.current.bootstrap.data?.settings.singleKeyShortcuts).toBe(false);
    } finally {
      await fixture.close();
    }
  });

  it("delivers articles after a feed is added with an initially empty snapshot", async () => {
    const fixture = await dataFixture(0);
    try {
      await fixture.mount();
      await waitFor("initial snapshot", () => !!fixture.current.bootstrap.data);
      const added = await fixture.application.invoke({
        operation: "createFeed",
        payload: {
          sourceKind: "published",
          title: "New subscription",
          feedUrl: "https://example.test/added.xml",
        },
      });
      await act(async () => fixture.services.refreshService.notifyDataChanged(1));
      await waitFor(
        "added feed",
        () => fixture.current.bootstrap.data?.feeds.some((feed) => feed.id === added.id) === true,
      );
      expect(fixture.titles).toEqual([]);
      await act(async () => {
        completeFeedRefresh(fixture.database.feeds, added.id, {
          httpStatus: 200,
          etag: null,
          parsed: {
            title: added.title,
            siteUrl: null,
            articles: [
              {
                externalId: "first",
                title: "First delivery",
                url: null,
                author: null,
                publishedAt: null,
                summary: "",
                imageUrl: null,
                feedContentHtml: null,
              },
            ],
          },
        });
        fixture.services.refreshService.notifyDataChanged(1);
      });
      await waitFor("first delivery", () => fixture.titles.includes("First delivery"));
      expect(fixture.current.bootstrap.data?.counts.unread).toBe(1);
    } finally {
      await fixture.close();
    }
  });
});
