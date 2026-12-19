import type { ReadableStreamDefaultReader } from "node:stream/web";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { ExtractionQueue } from "../../src/server/features/extraction/queue.js";
import { FeedRefreshService } from "../../src/server/features/refresh/service.js";
import { DefaultFeedSourceLoader } from "../../src/server/feed-source-loader.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";

const FEED_SOURCE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Delivery events</title>
    <link>https://example.test/</link>
    <description>Delivery event test feed</description>
    <item>
      <guid>delivered-story</guid>
      <title>Delivered story</title>
      <link>https://example.test/delivered-story</link>
      <pubDate>Tue, 11 Aug 2026 12:00:00 GMT</pubDate>
      <description>A newly delivered story.</description>
    </item>
  </channel>
</rss>`;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function feedResponse(): Response {
  return new Response(FEED_SOURCE, {
    status: 200,
    headers: { "Content-Type": "application/rss+xml" },
  });
}

async function within<T>(promise: Promise<T>, timeoutMs = 1_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("The operation timed out.")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function eventReader(reader: ReadableStreamDefaultReader<Uint8Array>): () => Promise<string> {
  const decoder = new TextDecoder();
  let buffered = "";
  return async () => {
    while (!buffered.includes("\n\n")) {
      const result = await reader.read();
      if (result.done) throw new Error("The event stream ended before the next event.");
      buffered += decoder.decode(result.value, { stream: true });
    }
    const boundary = buffered.indexOf("\n\n");
    const event = buffered.slice(0, boundary);
    buffered = buffered.slice(boundary + 2);
    return event;
  };
}

describe("feed refresh delivery events", () => {
  it("notifies only the owning account after delivered articles are committed", async () => {
    const database = new AppDatabase(":memory:");
    const auth = new AuthService(database.auth, 20, { maxAccounts: 100 });
    const firstUser = (await auth.register("first-reader", "reader-password"))?.user;
    const secondUser = (await auth.register("second-reader", "reader-password"))?.user;
    if (!firstUser || !secondUser) throw new Error("Test accounts were not created");
    const feed = database.feeds.createFeed(firstUser.id, {
      title: "First reader's feed",
      feedUrl: "https://example.test/first.xml",
      folderId: null,
    });
    const refresh = new FeedRefreshService(
      database.feeds,
      new DefaultFeedSourceLoader(
        (task) => database.feeds.runOutbound(task),
        1_000,
        undefined,
        async () => feedResponse(),
      ),
      1,
    );
    cleanups.push(
      () => database.close(),
      () => refresh.stop(),
    );

    const firstUserUnreadCounts: number[] = [];
    let secondUserNotifications = 0;
    refresh.subscribe(firstUser.id, () => {
      firstUserUnreadCounts.push(database.bootstrap.getBootstrap(firstUser.id).counts.unread);
    });
    refresh.subscribe(secondUser.id, () => {
      secondUserNotifications += 1;
    });

    expect(refresh.request([feed.id])).toEqual({ requested: 1, refreshingFeedIds: [feed.id] });
    await refresh.waitForIdle();

    expect(firstUserUnreadCounts).toEqual([1]);
    expect(secondUserNotifications).toBe(0);
    expect(database.bootstrap.getBootstrap(secondUser.id).counts.unread).toBe(0);
  });

  it("authenticates the hosted event stream, emits delivery changes, and closes cleanly", async () => {
    const database = new AppDatabase(":memory:");
    const auth = new AuthService(database.auth, 20, { maxAccounts: 100 });
    const extraction = new ExtractionQueue(database.extractions, 1, 1_000);
    const refresh = new FeedRefreshService(
      database.feeds,
      new DefaultFeedSourceLoader(
        (task) => database.feeds.runOutbound(task),
        1_000,
        undefined,
        async () => feedResponse(),
      ),
      1,
    );
    const app = await createApp({
      ...createApplicationServices({
        credentialCipher: null,
        database,
        extractionQueue: extraction,
        refreshService: refresh,
      }),
      authService: auth,
    });
    let appClosed = false;
    const controller = new AbortController();
    cleanups.push(
      () => database.close(),
      () => Promise.all([refresh.stop(), extraction.stop()]).then(() => undefined),
      async () => {
        controller.abort();
        if (!appClosed) await app.close();
      },
    );
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });

    const unauthorized = await fetch(`${origin}/api/refresh/events`);
    expect(unauthorized.status).toBe(401);
    expect(await unauthorized.json()).toEqual({ error: "Sign in to continue." });

    const registration = await fetch(`${origin}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "stream-reader", password: "reader-password" }),
    });
    const cookie = registration.headers.get("set-cookie")?.split(";", 1)[0];
    if (!cookie) throw new Error("Registration did not return a session cookie");
    const accountId = database.connection
      .prepare("SELECT id FROM users WHERE username = 'stream-reader'")
      .pluck()
      .get() as number;
    const feed = database.feeds.createFeed(accountId, {
      title: "Streamed feed",
      feedUrl: "https://example.test/stream.xml",
      folderId: null,
    });

    const session = await fetch(`${origin}/api/auth/session`, { headers: { Cookie: cookie } });
    const { readerVersion } = (await session.json()) as { readerVersion: string };
    expect(await registration.json()).toMatchObject({ readerVersion });
    const response = await fetch(`${origin}/api/refresh/events`, {
      headers: { Cookie: cookie },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    const reader = response.body?.getReader();
    if (!reader) throw new Error("The event stream did not return a response body");
    const nextEvent = eventReader(reader);
    expect(await within(nextEvent())).toBe(`event: connected\ndata: ${readerVersion}`);

    let ownerNotifications = 0;
    const unsubscribe = refresh.subscribe(accountId, () => {
      ownerNotifications += 1;
    });
    cleanups.push(unsubscribe);
    const folderResponse = await fetch(`${origin}/api/folders`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Created in another tab" }),
    });
    expect(folderResponse.status).toBe(200);
    const folder = (await folderResponse.json()) as { id: number };
    expect(await within(nextEvent())).toBe("data: changed");
    expect(database.folders.getFolder(accountId, folder.id)?.name).toBe("Created in another tab");
    expect(ownerNotifications).toBe(1);

    const invalidMove = await fetch(`${origin}/api/folders/${folder.id}`, {
      method: "PATCH",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ parentId: folder.id }),
    });
    expect(invalidMove.status).toBe(400);
    const read = await fetch(`${origin}/api/bootstrap`, { headers: { Cookie: cookie } });
    expect(read.status).toBe(200);
    expect(ownerNotifications).toBe(1);

    const otherSession = await auth.register("other-stream-reader", "reader-password");
    if (!otherSession) throw new Error("Could not create another account");
    const otherResponse = await fetch(`${origin}/api/folders`, {
      method: "POST",
      headers: {
        Cookie: auth.sessionCookie(otherSession.token, false),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Another account's folder" }),
    });
    expect(otherResponse.status).toBe(200);
    expect(ownerNotifications).toBe(1);

    const rename = await fetch(`${origin}/api/folders/${folder.id}`, {
      method: "PATCH",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Renamed in another tab" }),
    });
    expect(rename.status).toBe(200);
    expect(await within(nextEvent())).toBe("data: changed");
    expect(database.folders.getFolder(accountId, folder.id)?.name).toBe("Renamed in another tab");

    refresh.request([feed.id]);
    await refresh.waitForIdle();

    expect(await within(nextEvent())).toBe("data: changed");
    expect(database.bootstrap.getBootstrap(accountId).counts.unread).toBe(1);

    const sourceResponse = await fetch(`${origin}/api/refresh/events?reader=source-tab`, {
      headers: { Cookie: cookie },
      signal: controller.signal,
    });
    const sourceReader = sourceResponse.body?.getReader();
    if (!sourceReader) throw new Error("The source tab's event stream has no response body");
    const nextSourceEvent = eventReader(sourceReader);
    const updatedSession = await fetch(`${origin}/api/auth/session`, {
      headers: { Cookie: cookie },
    });
    const updated = (await updatedSession.json()) as { readerVersion: string };
    expect(updated.readerVersion).not.toBe(readerVersion);
    expect(await within(nextSourceEvent())).toBe(
      `event: connected\ndata: ${updated.readerVersion}`,
    );
    const providerChange = await fetch(`${origin}/api/ai/features/article_summary`, {
      method: "PATCH",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/json",
        "X-Feedfold-Reader": "source-tab",
      },
      body: JSON.stringify({ provider: "openai" }),
    });
    expect(providerChange.status).toBe(200);
    expect(await within(nextEvent())).toBe("data: changed");
    const sourceEvent = nextSourceEvent();
    sourceEvent.catch(() => {});
    await expect(within(sourceEvent, 300)).rejects.toThrow("The operation timed out.");

    const logout = await fetch(`${origin}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(logout.status).toBe(204);
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect((await within(reader.read())).done).toBe(true);

    await within(app.close());
    appClosed = true;
    expect((await within(reader.read())).done).toBe(true);
  });
});
