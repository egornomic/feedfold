import type { InjectOptions } from "fastify";
import { describe, expect, it } from "vitest";
import type { Rule } from "../../src/shared/rules.js";
import type { Feed, Folder } from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { afterTest } from "../helpers/resources.js";
import { createTestAuth, registerReader } from "../helpers/session.js";
import { openTestDatabase } from "../helpers/storage.js";

describe("feed and folder management", () => {
  it("uses the library interval for each new account and keeps each reader's changes", async () => {
    const database = openTestDatabase(":memory:", 10);
    const auth = createTestAuth(database, { maxAccounts: 2 });
    const { app, close } = await createTestApp(database, auth);
    afterTest(close);

    const subscribe = async (cookie: string, publication: string) => {
      const response = await app.inject({
        method: "POST",
        url: "/api/feeds",
        headers: { cookie },
        payload: {
          sourceKind: "published",
          feedUrl: `https://example.test/${publication}.xml`,
          paused: true,
        },
      });
      expect(response.statusCode).toBe(200);
      return response.json<Feed>().pollIntervalMinutes;
    };

    const reader = await registerReader(app);
    expect(await subscribe(reader, "news")).toBe(10);
    const save = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: reader },
      payload: { pollIntervalMinutes: 180 },
    });
    expect(save.statusCode).toBe(200);

    const other = await registerReader(app, "other-reader");
    expect(await subscribe(other, "weather")).toBe(10);
    expect(await subscribe(reader, "sports")).toBe(180);
  });

  it("manages a subscription in place and returns persisted feed settings", async () => {
    const database = openTestDatabase(":memory:", 37);
    const authService = createTestAuth(database, { maxAccounts: 100 });
    const { app, close } = await createTestApp(database, authService);
    afterTest(close);

    const readerCookie = await registerReader(app);
    const otherCookie = await registerReader(app, "other-reader");
    const request = (options: InjectOptions) =>
      app.inject({ ...options, headers: { ...options.headers, cookie: readerCookie } });

    const inbox = (
      await request({
        method: "POST",
        url: "/api/folders",
        payload: { name: "Inbox", parentId: null },
      })
    ).json<Folder>();
    const archive = (
      await request({
        method: "POST",
        url: "/api/folders",
        payload: { name: "Archive", parentId: null },
      })
    ).json<Folder>();

    const missingParent = await request({
      method: "POST",
      url: "/api/folders",
      payload: { name: "Orphan", parentId: 999_999 },
    });
    expect(missingParent.statusCode).toBe(400);
    expect(missingParent.json()).toEqual({
      error: "That feed or folder no longer exists. Reload and try again.",
    });

    const nestedFolder = (
      await request({
        method: "POST",
        url: "/api/folders",
        payload: { name: "Nested", parentId: inbox.id },
      })
    ).json<Folder>();
    const cyclicFolder = await request({
      method: "PATCH",
      url: `/api/folders/${inbox.id}`,
      payload: { parentId: nestedFolder.id },
    });
    expect(cyclicFolder.statusCode).toBe(400);
    expect(cyclicFolder.json()).toEqual({ error: "Choose a parent outside this folder." });

    const createResponse = await request({
      method: "POST",
      url: "/api/feeds",
      payload: {
        sourceKind: "published",
        title: "Original name",
        feedUrl: "https://example.test/feed.xml",
        siteUrl: "https://example.test/",
        folderId: inbox.id,
        paused: true,
      },
    });
    expect(createResponse.statusCode).toBe(200);
    const createdFeed = createResponse.json<Feed>();
    expect(createdFeed).toMatchObject({
      title: "Original name",
      folderId: inbox.id,
      pollIntervalMinutes: 180,
      paused: true,
    });
    expect(new Date(createdFeed.createdAt).toISOString()).toBe(createdFeed.createdAt);

    const duplicateFeed = await request({
      method: "POST",
      url: "/api/feeds",
      payload: {
        sourceKind: "published",
        feedUrl: createdFeed.feedUrl,
        folderId: null,
      },
    });
    expect(duplicateFeed.statusCode).toBe(409);
    expect(duplicateFeed.json()).toEqual({ error: "This item already exists." });

    const missingRuleScope = await request({
      method: "POST",
      url: "/api/rules",
      payload: {
        name: "Missing feed",
        feedId: 999_999,
        folderId: null,
        conditions: [{ field: "title", pattern: "example" }],
        conditionOperator: "and",
        action: "hide",
        enabled: true,
      },
    });
    expect(missingRuleScope.statusCode).toBe(400);
    expect(missingRuleScope.json()).toEqual({
      error: "That feed or folder no longer exists. Reload and try again.",
    });

    const getResponse = await request({
      method: "GET",
      url: `/api/feeds/${createdFeed.id}`,
    });
    expect(getResponse.statusCode).toBe(200);
    expect(getResponse.json<Feed>()).toEqual(createdFeed);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/feeds/${createdFeed.id}`,
          headers: { cookie: otherCookie },
        })
      ).statusCode,
    ).toBe(404);

    const renamedFolder = await request({
      method: "PATCH",
      url: `/api/folders/${archive.id}`,
      payload: { name: "Read later" },
    });
    expect(renamedFolder.json<Folder>()).toMatchObject({ id: archive.id, name: "Read later" });

    const updatedFeed = await request({
      method: "PATCH",
      url: `/api/feeds/${createdFeed.id}`,
      payload: { title: "Personal name", folderId: archive.id },
    });
    expect(updatedFeed.json<Feed>()).toMatchObject({
      id: createdFeed.id,
      title: "Personal name",
      folderId: archive.id,
      feedUrl: createdFeed.feedUrl,
    });

    const feedRule = await request({
      method: "POST",
      url: "/api/rules",
      payload: {
        name: "Hide promotions",
        feedId: createdFeed.id,
        folderId: null,
        conditions: [{ field: "title", pattern: "sponsored" }],
        conditionOperator: "and",
        action: "hide",
        enabled: true,
      },
    });
    expect(feedRule.json<Rule>()).toMatchObject({
      feedId: createdFeed.id,
      folderId: null,
    });

    const folderRule = await request({
      method: "POST",
      url: "/api/rules",
      payload: {
        name: "Mark announcements read",
        feedId: null,
        folderId: archive.id,
        conditions: [{ field: "title", pattern: "announcement" }],
        conditionOperator: "and",
        action: "mark_read",
        enabled: true,
      },
    });
    expect(folderRule.json<Rule>()).toMatchObject({
      feedId: null,
      folderId: archive.id,
    });

    expect(
      (
        await request({
          method: "DELETE",
          url: `/api/feeds/${createdFeed.id}`,
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await request({
          method: "GET",
          url: `/api/feeds/${createdFeed.id}`,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await request({ method: "GET", url: "/api/rules" })).json<{ rules: Rule[] }>().rules,
    ).toEqual([expect.objectContaining({ id: folderRule.json<Rule>().id })]);
  });
});
