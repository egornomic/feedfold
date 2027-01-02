import { describe, expect, it } from "vitest";
import { youtubeMediaFromUrl } from "../../src/shared/youtube.js";
import { completeFeedRefresh } from "../helpers/feeds.js";
import { backlogArticles, createReaderFeed, subscribeToFeed } from "../helpers/reader-backlog.js";
import { openTestDatabase } from "../helpers/storage.js";

function balancedReader() {
  const db = openTestDatabase(":memory:");
  db.settings.updateSettings(1, { ordering: "balanced" });

  function deliver(
    feed: string,
    items: { title: string; url?: string; hours?: number; summary?: string }[],
    folderId?: number,
  ) {
    const { id } = createReaderFeed(db, feed, `https://example.test/${feed}.xml`);
    if (folderId) db.feeds.updateFeed(1, id, { folderId });
    completeFeedRefresh(db, id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        title: feed,
        siteUrl: null,
        articles: items.map(({ title, url, summary, hours = 0 }, index) => ({
          title,
          url: url ?? null,
          media: url ? youtubeMediaFromUrl(url) : null,
          publishedAt: new Date(Date.now() - hours * 3_600_000).toISOString(),
          externalId: String(index),
          summary: summary ?? "",
          author: null,
          imageUrl: null,
          feedContentHtml: null,
        })),
      },
    });
    return db.articles.listArticlePage(1, { state: "all", feedId: id }).articles;
  }

  const unread = () => db.articles.listArticlePage(1, { state: "unread" }).articles;

  return { db, deliver, unread };
}

async function previewLibrary(items: { title: string; publishedAt: string }[]) {
  const { db } = balancedReader();
  await subscribeToFeed(db, "https://example.test/news.xml", {
    title: "News",
    siteUrl: null,
    articles: backlogArticles("News", items),
  });
  return db;
}

describe("balanced unread stories", () => {
  it("ranks individual reports against recent reads when grouping is off", () => {
    const { db, deliver, unread } = balancedReader();
    const [prior] = deliver("morning", [
      { title: "NASA releases first images from Nancy Grace Roman Space Telescope", hours: 6 },
    ]);
    const [lead] = deliver("science", [
      { title: "NASA releases images from Nancy Grace Roman Space Telescope" },
    ]);
    const [other] = deliver("travel", [{ title: "A weekend on the river", hours: 1 }]);
    const [related] = deliver("space", [
      { title: "Nancy Grace Roman Space Telescope images released by NASA", hours: 2 },
    ]);
    if (!prior || !lead || !related) throw new Error("Missing telescope reports");
    db.articles.updateArticleState(1, prior.id, { isRead: true });
    const grouped = [other, { ...lead, storyId: lead.id }, { ...related, storyId: lead.id }];
    expect(unread()).toEqual(grouped);
    db.settings.updateSettings(1, { groupRelatedArticles: false });
    expect(unread()).toEqual([other, lead, related]);
    db.settings.updateSettings(1, { groupRelatedArticles: true });
    expect(unread()).toEqual(grouped);
  });

  it("keeps all coverage across page boundaries, even after reading the lead", () => {
    const { db, deliver, unread } = balancedReader();
    const [lead] = deliver("news", [{ title: "Tesla and SpaceX end merger talks" }]);
    const [related] = deliver("analysis", [
      { title: "Tesla, SpaceX call off merger talks", hours: 2 },
    ]);
    const [other] = deliver("science", [{ title: "A new space telescope", hours: 1 }]);
    if (!lead || !related || !other) {
      throw new Error("Missing delivery");
    }
    const first = db.articles.listArticlePage(1, { state: "unread", limit: 1 });
    expect(first.articles).toMatchObject([{ id: lead.id, storyId: lead.id }]);
    if (!first.nextCursor) {
      throw new Error("Missing continuation");
    }
    const linked = db.articles.listArticlePage(1, { state: "unread", anchorId: related.id });
    expect(linked.articles[linked.anchorIndex ?? -1]?.id).toBe(related.id);
    db.articles.updateArticleState(1, lead.id, { isRead: true });
    const second = db.articles.listArticlePage(1, { cursor: first.nextCursor });
    expect(second.articles).toMatchObject([{ id: related.id, storyId: lead.id, isRead: false }]);
    if (!second.nextCursor) {
      throw new Error("Missing next story");
    }
    const last = db.articles.listArticlePage(1, { cursor: second.nextCursor });
    expect(last.articles).toEqual([other]);
    expect(last.nextCursor).toBeNull();
    expect(unread()).toEqual([other, related]);
  });

  it("keeps reports from different feeds separate in Grouped and leaves other filters uncollapsed", () => {
    const { db, deliver, unread } = balancedReader();
    const [first] = deliver("one", [{ title: "Mistral 5 Nano and Flash" }]);
    const [second] = deliver("two", [{ title: "Mistral 5 Flash and Nano", hours: 2 }]);
    const [other] = deliver("three", [{ title: "A weekend on the river", hours: 1 }]);
    expect(unread().map((row) => row.storyId)).toEqual([first?.id, first?.id, undefined]);
    expect(db.articles.listArticlePage(1, { state: "unread", search: "Mistral" }).articles).toEqual(
      [first, second],
    );
    expect(db.articles.listArticlePage(1, { state: "unread", groupBy: "feed" }).articles).toEqual([
      first,
      other,
      second,
    ]);
    expect(db.articles.listArticlePage(1, { state: "all" }).articles).toEqual([
      first,
      other,
      second,
    ]);
    db.settings.updateSettings(1, { ordering: "chronological" });
    expect(unread()).toEqual([first, other, second]);
    db.settings.updateSettings(1, { sortDirection: "oldest" });
    expect(unread()).toEqual([second, other, first]);
  });

  it("previews two stories per feed and keeps every related article in reading order", () => {
    const { db, deliver } = balancedReader();
    const [lead, update, second, third, followUp] = deliver("news", [
      { title: "Tesla and SpaceX end merger talks" },
      { title: "Tesla, SpaceX call off merger talks", hours: 2 },
      { title: "City council approves rail extension", hours: 3 },
      { title: "Weekend weather forecast", hours: 4 },
      { title: "City council votes for rail extension", hours: 5 },
    ]);
    const [other, last] = deliver("analysis", [
      { title: "Tesla and SpaceX halt merger talks", hours: 1 },
      { title: "Volcano erupts in Iceland", hours: 6 },
    ]);
    if (!lead?.feedId || !update || !second || !third || !followUp) throw new Error("Missing feed");
    const query = { state: "unread", groupBy: "feed" } as const;
    const preview = [
      { ...lead, storyId: lead.id },
      { ...update, storyId: lead.id },
      { ...second, storyId: second.id },
      { ...followUp, storyId: second.id },
    ];
    expect(db.articles.listArticlePage(1, query).articles).toEqual([...preview, other, last]);
    expect(db.articles.listArticlePage(1, { ...query, feedId: lead.feedId }).articles).toEqual([
      ...preview,
      third,
    ]);
    const first = db.articles.listArticlePage(1, { ...query, limit: 3 });
    expect(first.articles).toEqual(preview.slice(0, 3));
    if (!first.nextCursor) throw new Error("Missing continuation");
    db.articles.updateArticleState(1, second.id, { isRead: true });
    expect(db.articles.listArticlePage(1, { cursor: first.nextCursor }).articles).toEqual([
      preview[3],
      other,
      last,
    ]);
    expect(db.articles.listArticlePage(1, query).articles).toEqual([
      ...preview.slice(0, 2),
      third,
      other,
      last,
    ]);
  });

  it("keeps a better match for a third story out of the preview", () => {
    const { db, deliver } = balancedReader();
    const [first, second, third, update] = deliver("space", [
      { title: "Mars mission Orion lands" },
      { title: "Stock markets close higher", hours: 1 },
      { title: "Mars mission Apollo visits Europa", hours: 2 },
      { title: "Mars mission Apollo lands on Europa", hours: 3 },
      { title: "Other headlines for local communities", hours: 4 },
    ]);
    if (!first?.feedId || !third) throw new Error("Missing feed");
    const query = { state: "unread", groupBy: "feed" } as const;
    expect(db.articles.listArticlePage(1, query).articles).toEqual([first, second]);
    const feed = db.articles.listArticlePage(1, { ...query, feedId: first.feedId });
    expect(feed.articles.slice(2, 4)).toEqual([
      { ...third, storyId: third.id },
      { ...update, storyId: third.id },
    ]);
  });

  it("uses older headlines to distinguish recurring phrases in a two-story preview", async () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const db = await previewLibrary([
      { title: "Oxford council approves library", publishedAt: hoursAgo(0) },
      { title: "Weekend weather forecast", publishedAt: hoursAgo(1) },
      { title: "Oxford council approves transit", publishedAt: hoursAgo(2) },
      { title: "Oxford council approves playground", publishedAt: hoursAgo(72) },
      { title: "Oxford council approves budget", publishedAt: hoursAgo(80) },
      { title: "Oxford council approves housing", publishedAt: hoursAgo(90) },
      { title: "Oxford council approves bridge", publishedAt: hoursAgo(100) },
    ]);
    const [library, weather] = db.articles.listArticlePage(1, { state: "all" }).articles;
    const preview = db.articles.listArticlePage(1, { state: "unread", groupBy: "feed" });
    expect(preview.articles).toEqual([library, weather]);
  });

  it("includes the full 48 hours after the second lead and keeps the cutoff article unread", async () => {
    const cutoff = "2026-09-20T12:00:00.001Z";
    const db = await previewLibrary([
      { title: "Weather forecast", publishedAt: "2026-09-23T12:00:00.000Z" },
      { title: "Orion crew capsule lands", publishedAt: "2026-09-22T12:00:00.001Z" },
      { title: "Orion crew capsule lands safely", publishedAt: cutoff },
      { title: "Orion crew capsule lands offshore", publishedAt: "2026-09-20T12:00:00.000Z" },
    ]);
    const query = { state: "unread", groupBy: "feed" } as const;
    const preview = db.articles.listArticlePage(1, query);
    expect(preview.articles.map((article) => article.title)).toEqual([
      "Weather forecast",
      "Orion crew capsule lands",
      "Orion crew capsule lands safely",
    ]);
    const marked = db.articles.markArticlesRead(1, {
      state: "unread",
      olderThan: cutoff,
      confirmedCount: 1,
    });
    expect(marked).toBe(1);
    expect(db.articles.listArticlePage(1, { state: "unread" }).articles).toEqual(preview.articles);
  });

  it("reports a removed story member even when another article takes its place", async () => {
    const db = await previewLibrary([
      { title: "Budget vote", publishedAt: "2026-09-22T13:00:00.000Z" },
      { title: "Orion crew capsule lands", publishedAt: "2026-09-22T12:00:00.000Z" },
      { title: "Orion crew capsule lands safely", publishedAt: "2026-09-22T11:00:00.000Z" },
      { title: "Weather forecast", publishedAt: "2026-09-22T10:00:00.000Z" },
    ]);
    const [budget, lead, member] = db.articles.listArticlePage(1, { state: "all" }).articles;
    if (!budget || !lead || !member) throw new Error("Missing articles");
    db.articles.updateArticleState(1, budget.id, { isRead: true });
    const query = { state: "unread", limit: 1 } as const;
    const first = db.articles.listArticlePage(1, query);
    expect(first.continuesStory).toBe(true);
    if (!first.snapshotId) throw new Error("Missing reading list");

    // On another device, the reader puts one item back and finishes another.
    db.articles.updateArticleState(1, budget.id, { isRead: false });
    db.articles.updateArticleState(1, member.id, { isRead: true });
    const refreshed = db.articles.listArticlePage(1, {
      ...query,
      previousSnapshot: first.snapshotId,
    });
    expect(refreshed.removedIds).toEqual([member.id]);
    expect(refreshed.articles).toEqual([budget]);
    if (!refreshed.nextCursor) throw new Error("Missing next page");
    const next = db.articles.listArticlePage(1, { cursor: refreshed.nextCursor });
    expect(next.articles).toEqual([lead]);
  });

  it("keeps a linked story together and limits only Balanced Unread previews by story", () => {
    const { db, deliver } = balancedReader();
    const [first, second, lead, member, earlier] = deliver("project", [
      { title: "Project preview" },
      { title: "Project roadmap", hours: 1 },
      { title: "Project layout", url: "https://github.com/example/project/commit/a", hours: 2 },
      { title: "Project styles", url: "https://github.com/example/project/commit/b", hours: 3 },
      { title: "Project announcement", hours: 4 },
    ]);
    if (!first?.feedId || !lead || !member) throw new Error("Missing project");
    const query = { state: "unread", groupBy: "feed" } as const;
    const linked = db.articles.listArticlePage(1, { ...query, anchorId: member.id });
    expect(linked.articles).toEqual([
      first,
      { ...lead, storyId: lead.id },
      { ...member, storyId: lead.id },
    ]);
    expect(linked.anchorIndex).toBe(2);
    db.feeds.updateFeed(1, first.feedId, { sortDirection: "oldest" });
    expect(db.articles.listArticlePage(1, query).articles).toEqual([
      earlier,
      { ...member, storyId: member.id },
      { ...lead, storyId: member.id },
    ]);
    expect(db.articles.listArticlePage(1, { ...query, search: "Project" }).articles).toEqual([
      earlier,
      member,
    ]);
    expect(db.articles.listArticlePage(1, { ...query, state: "all" }).articles).toEqual([
      earlier,
      member,
    ]);
    db.settings.updateSettings(1, { ordering: "chronological" });
    expect(db.articles.listArticlePage(1, query).articles).toEqual([earlier, member]);
    expect(db.articles.listArticlePage(1, { ...query, feedId: first.feedId }).articles).toEqual([
      earlier,
      member,
      lead,
      second,
      first,
    ]);
  });

  it("uses a folder's Balanced setting only inside that folder when the inbox is chronological", () => {
    const { db, deliver } = balancedReader();
    const folder = db.folders.createFolder(1, { name: "Updates" });
    const rows = deliver(
      "news",
      [
        { title: "Tesla and SpaceX end merger talks" },
        { title: "Tesla, SpaceX call off merger talks", hours: 2 },
      ],
      folder.id,
    );
    const feedId = rows[0]?.feedId;
    if (!feedId) {
      throw new Error("Missing feed");
    }
    db.folders.updateFolder(1, folder.id, { ordering: "balanced" });
    db.settings.updateSettings(1, { ordering: "chronological" });
    for (const view of [{}, { groupBy: "feed" as const }]) {
      const query = { state: "unread" as const, ...view };
      expect(db.articles.listArticlePage(1, query).articles).toEqual(rows);
      for (const scope of [{ folderId: folder.id }, { feedId }]) {
        const page = db.articles.listArticlePage(1, { ...query, ...scope });
        expect(page.articles.map((row) => row.storyId)).toEqual([rows[0]?.id, rows[0]?.id]);
      }
    }
  });

  it("gives a fresh third source a turn before a second article from a busy folder", () => {
    const { db, deliver, unread } = balancedReader();
    const folder = db.folders.createFolder(1, { name: "News" });
    const [first, next] = deliver(
      "news",
      [{ title: "Town elections" }, { title: "Rail timetable", hours: 2 }],
      folder.id,
    );
    const [second] = deliver("travel", [{ title: "The streets of Venice", hours: 1 }]);
    const [third] = deliver("sports", [{ title: "Court highlights", hours: 3 }]);
    expect(unread()).toEqual([first, second, third, next]);
  });

  it("lets a fresh update precede a stale first story from another folder", () => {
    const { db, deliver, unread } = balancedReader();
    const folder = db.folders.createFolder(1, { name: "Archive" });
    const [stale] = deliver("archive", [{ title: "Weekend preview", hours: 96 }], folder.id);
    const fresh = deliver("news", [{ title: "Final score" }, { title: "Match report", hours: 3 }]);
    expect(unread()).toEqual([...fresh, stale]);
  });

  it("uses the selected folder's oldest-first direction even with a newest-first inbox", () => {
    const { db, deliver } = balancedReader();
    const { id } = db.folders.createFolder(1, { name: "Backlog" });
    db.folders.updateFolder(1, id, { sortDirection: "oldest" });
    const [early] = deliver("weekly", [{ title: "Season preview", hours: 72 }], id);
    const [late] = deliver("daily", [{ title: "Match report" }], id);
    expect(db.articles.listArticlePage(1, { state: "unread", folderId: id }).articles).toEqual([
      early,
      late,
    ]);
  });

  it("collects translated coverage and leaves posts that quote it in their own rows", () => {
    const { deliver, unread } = balancedReader();
    const [lead] = deliver("en", [{ title: "Spotify Wrapped 2026 introduces Audio Twins" }]);
    const [translation] = deliver("de", [
      { title: "Spotify Wrapped 2026 ist da, die Highlights im Überblick", hours: 2 },
    ]);
    const comments = deliver("social", [
      {
        title: "",
        summary: "I miss last year's design. Spotify Wrapped 2026 introduces Audio Twins",
        hours: 1,
      },
      {
        title: "",
        summary: "My favorite feature! Spotify Wrapped 2026 introduces Audio Twins",
        hours: 3,
      },
    ]);
    expect(unread()).toEqual([
      { ...lead, storyId: lead?.id },
      { ...translation, storyId: lead?.id },
      ...comments,
    ]);
  });

  it("collects broadcasts by title, ignores sponsorship text and keeps today's event fresh", () => {
    const { db, deliver, unread } = balancedReader();
    const broadcast = (i: number) => ({
      title: `K${(i % 5) + 1} D${i < 5 ? 2 : 1} | Open | Polish Squash Tour Open - Legionowo`,
      hours: i,
      summary: "Join our sponsors on Discord and subscribe for daily highlights",
      url: `https://www.youtube.com/watch?v=match${String(i).padStart(6, "0")}`,
    });
    const broadcasts = deliver(
      "sport",
      Array.from({ length: 10 }, (_, i) => broadcast(i)),
    );
    const [yesterday] = deliver("replays", [
      { ...broadcast(10), hours: 23, title: "D1 | Polish Squash Tour Open - Legionowo" },
    ]);
    const [unrelated] = deliver("games", [
      { ...broadcast(11), title: "A tour of a medieval town", hours: 1 },
    ]);
    if (!yesterday || !unrelated) {
      throw new Error("Missing videos");
    }
    db.articles.updateArticleState(1, yesterday.id, { isRead: true });
    expect(unread()).toEqual([
      ...broadcasts.map((article) => ({ ...article, storyId: broadcasts[0]?.id })),
      unrelated,
    ]);
    db.settings.updateSettings(1, { groupRelatedArticles: false });
    expect(unread()).toEqual([broadcasts[0], unrelated, ...broadcasts.slice(1)]);
  });

  it("collects one repository's commit burst without folding releases or the previous day", () => {
    const { deliver, unread } = balancedReader();
    const repo = "https://github.com/example/project/";
    const rows = deliver("changes", [
      { title: "Fix keyboard shortcuts", url: `${repo}commit/abc` },
      { title: "Add swipe support", url: `${repo}commit/def`, hours: 1 },
      { title: "New theme", url: `${repo}commit/ghi`, hours: 26 },
      { title: "Project desktop release 1.3.0", url: `${repo}releases/tag/1.3.0`, hours: 27 },
      { title: "Project desktop release 1.2.0", url: `${repo}releases/tag/1.2.0`, hours: 29 },
    ]);
    expect(unread().map((article) => article.storyId)).toEqual([
      rows[0]?.id,
      rows[0]?.id,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("moves a second report down after an individual read, but not after a bulk clear", () => {
    const { db, deliver, unread } = balancedReader();
    const [prior] = deliver("morning", [
      { title: "NASA releases first images from Nancy Grace Roman Space Telescope", hours: 8 },
    ]);
    const [repeat] = deliver("afternoon", [
      { title: "NASA releases images from Nancy Grace Roman Space Telescope" },
    ]);
    const [fresh] = deliver("other", [{ title: "A weekend on the river", hours: 1 }]);
    if (!prior) {
      throw new Error("Missing prior story");
    }
    const articleIds = [prior.id];
    db.articles.markArticlesRead(1, { articleIds });
    expect(unread()).toEqual([repeat, fresh]);
    db.articles.updateArticleState(1, prior.id, { isRead: false });
    db.articles.markArticlesRead(1, { articleIds, opened: true });
    expect(unread()).toEqual([fresh, repeat]);
    db.articles.updateArticleState(1, prior.id, { isRead: false });
    db.articles.markArticlesRead(1, { articleIds });
    expect(unread()).toEqual([repeat, fresh]);
    db.articles.updateArticleState(1, prior.id, { isRead: false });
    db.articles.updateArticleState(1, prior.id, { isRead: true });
    db.articles.updateArticleState(1, prior.id, { isSaved: true });
    expect(unread()).toEqual([fresh, repeat]);
  });

  it("keeps a new version ahead of unrelated older news", () => {
    const { db, deliver, unread } = balancedReader();
    const release = (version: string) => `Android 17 QPR3 Beta ${version} rolling out for Pixel`;
    const [prior] = deliver("yesterday", [{ title: release("5"), hours: 21 }]);
    const [update] = deliver("today", [{ title: release("6") }]);
    const [other] = deliver("other", [{ title: "Travel with a folding bike", hours: 2 }]);
    if (!prior) {
      throw new Error("Missing prior release");
    }
    db.articles.updateArticleState(1, prior.id, { isRead: true });
    expect(unread()).toEqual([update, other]);
  });

  it("recognizes a short headline linking to the same page and ignores older history", () => {
    const { db, deliver, unread } = balancedReader();
    const url = "https://example.test/guides";
    const [post] = deliver("author", [{ title: "UI style guides", url, hours: 88 }]);
    const [link] = deliver("links", [
      { title: "Collection de références graphiques", url: `${url}/`, hours: 118 },
    ]);
    const [other] = deliver("news", [{ title: "City guide to Warsaw", hours: 90 }]);
    if (!post || !link || !other) throw new Error("Missing delivery");
    expect(unread()).toEqual([{ ...post, storyId: post.id }, { ...link, storyId: post.id }, other]);
    db.articles.updateArticleState(1, link.id, { isRead: true });
    expect(unread()).toEqual([other, post]);
    db.connection
      .prepare("UPDATE library_articles SET read_at = ? WHERE article_id = ?")
      .run(new Date(Date.now() - 4 * 86_400_000).toISOString(), link.id);
    expect(unread()).toEqual([post, other]);
  });
});
