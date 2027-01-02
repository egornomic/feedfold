import { assert, describe, expect, it } from "vitest";
import { ApiError } from "../../src/client/api/api-contract.js";
import { AppDatabase } from "../../src/server/database.js";
import type { AuthOptions } from "../../src/server/features/auth/service.js";
import { createTestApp } from "../helpers/app.js";
import { webReader } from "../helpers/reader-api.js";
import { afterTest, temporaryPath } from "../helpers/resources.js";
import { cookieFrom, createTestAuth, registerReader } from "../helpers/session.js";
import { openTestDatabase } from "../helpers/storage.js";

async function authApp(publicOrigin?: string, options?: AuthOptions) {
  const database = openTestDatabase(":memory:");
  const authService = createTestAuth(database, options);
  const { app, close } = await createTestApp(
    database,
    authService,
    publicOrigin ? { publicOrigin } : {},
  );
  afterTest(close);
  return { app, database };
}

describe("hosted account authentication", () => {
  it("keeps reading and logout available when device key storage is unavailable", async () => {
    const { app, database } = await authApp();
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const api = webReader(origin);
    await api.register("storage-unavailable", "reader-password");
    expect((await api.session()).username).toBe("storage-unavailable");
    expect((await api.bootstrap()).aiSettings.credentialStorageAvailable).toBe(false);
    const controller = new AbortController();
    controller.abort();
    await expect(api.bootstrap(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect((await api.bootstrap()).counts.all).toBe(0);
    await expect(api.saveAiProviderKey("openai", "must-not-be-stored")).rejects.toThrow(
      "Secure key storage is unavailable",
    );
    expect(database.connection.prepare("SELECT COUNT(*) FROM ai_credentials").pluck().get()).toBe(
      0,
    );
    await api.logout();
    await expect(api.session()).rejects.toMatchObject({ status: 401 });
  });

  it("reports key storage only on devices that can access provider keys", async () => {
    const { app } = await authApp();
    const cookie = await registerReader(app);
    for (const device of [crypto.randomUUID(), null]) {
      const headers = device ? { cookie, "x-feedfold-device": device } : { cookie };
      const readKey = await app.inject({ url: "/api/ai/providers/openai/key", headers });
      expect(readKey.statusCode).toBe(device ? 200 : 400);
      const initial = await app.inject({ url: "/api/bootstrap", headers });
      const selected = await app.inject({
        method: "PATCH",
        url: "/api/ai/features/article_summary",
        headers,
        payload: { provider: "openai" },
      });
      expect([initial.statusCode, selected.statusCode]).toEqual([200, 200]);
      expect([
        initial.json().aiSettings.credentialStorageAvailable,
        selected.json().credentialStorageAvailable,
      ]).toEqual([!!device, !!device]);
    }
  });

  it("uses opaque public account IDs and atomically enforces the account cap", async () => {
    const { app, database } = await authApp(undefined, { maxAccounts: 2 });
    const attempts = await Promise.all(
      ["first-reader", "second-reader", "third-reader"].map((username) =>
        app.inject({
          method: "POST",
          url: "/api/auth/register",
          payload: { username, password: "reader-password" },
        }),
      ),
    );

    expect(attempts.map(({ statusCode }) => statusCode).sort()).toEqual([201, 201, 403]);
    expect(
      database.connection.prepare("SELECT COUNT(*) FROM users WHERE enabled = 1").pluck().get(),
    ).toBe(2);
    for (const response of attempts.filter(({ statusCode }) => statusCode === 201)) {
      expect(response.json()).toEqual({
        readerVersion: expect.any(String),
        user: {
          id: expect.stringMatching(/^[a-f0-9]{32}$/),
          username: expect.any(String),
          hasPassword: true,
        },
      });
      const bootstrap = await app.inject({
        method: "GET",
        url: "/api/bootstrap",
        headers: { cookie: cookieFrom(response.headers["set-cookie"]) },
      });
      expect(bootstrap.json().feeds).toEqual([]);
      const session = await app.inject({
        url: "/api/auth/session",
        headers: { cookie: cookieFrom(response.headers["set-cookie"]) },
      });
      expect(session.json().user).toEqual(response.json().user);
    }
  });

  it("rejects unknown sign-ins and duplicate names regardless of case", async () => {
    const { app } = await authApp(undefined, { maxAccounts: 2 });
    const signIn = (password: string) =>
      app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "reader", password },
      });
    const unknown = await signIn("wrong-password");
    expect(unknown.statusCode).toBe(401);
    const cookie = await registerReader(app);
    const duplicate = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "READER", password: "another-password" },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({
      error: "The account could not be created. Choose another name or try again.",
    });
    const wrongPassword = await signIn("wrong-password");
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongPassword.json()).toEqual(unknown.json());
    const session = await app.inject({ url: "/api/auth/session", headers: { cookie } });
    const login = await signIn("reader-password");
    expect(login.statusCode).toBe(200);
    expect(session.json().user).toMatchObject({ username: "reader" });
    expect(login.json().user).toEqual(session.json().user);
  });

  it("does not exceed the account cap across database connections", async () => {
    const databasePath = temporaryPath();
    const firstDatabase = new AppDatabase(databasePath);
    const secondDatabase = new AppDatabase(databasePath);
    try {
      const first = createTestAuth(firstDatabase, { maxAccounts: 1 });
      const second = createTestAuth(secondDatabase, { maxAccounts: 1 });
      const registrations = await Promise.all([
        first.register("first-reader", "reader-password"),
        second.register("second-reader", "reader-password"),
      ]);
      expect(registrations.filter(Boolean)).toHaveLength(1);
      expect(
        firstDatabase.connection
          .prepare("SELECT COUNT(*) FROM users WHERE enabled = 1")
          .pluck()
          .get(),
      ).toBe(1);
    } finally {
      secondDatabase.close();
      firstDatabase.close();
    }
  });

  it("persists keyed login cooldowns across authentication service instances", async () => {
    const databasePath = temporaryPath();
    const firstDatabase = new AppDatabase(databasePath);
    const secondDatabase = new AppDatabase(databasePath);
    const limits: AuthOptions = {
      rateLimits: {
        loginPerIp: { attempts: 20, windowMs: 60_000 },
        loginPerAccount: { attempts: 2, windowMs: 60_000 },
      },
    };
    try {
      const first = createTestAuth(firstDatabase, limits);
      expect(first.limits.login("192.0.2.15", "Reader")).toBeNull();
      expect(first.limits.login("192.0.2.15", "reader")).toBeNull();

      const afterRestart = createTestAuth(secondDatabase, limits);
      expect(afterRestart.limits.login("198.51.100.8", "READER")).toBeGreaterThan(0);
    } finally {
      secondDatabase.close();
      firstDatabase.close();
    }
  });

  it("limits bursts across account routes while keeping the reader and sign-out available", async () => {
    const { app, database } = await authApp(undefined, {
      rateLimits: { requestsPerIp: { attempts: 3, windowMs: 60_000 } },
    });
    const payload = { username: "reader", password: "reader-password" };
    const registration = await app.inject({ method: "POST", url: "/api/auth/register", payload });
    const headers = { cookie: cookieFrom(registration.headers["set-cookie"]) };
    for (const url of ["/api/auth/session", "/api/auth/passkeys"]) {
      expect((await app.inject({ url, headers })).statusCode).toBe(200);
    }
    const limited = await app.inject({
      method: "POST",
      url: "/api/auth/passkeys/options",
      headers,
    });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect((await app.inject({ url: "/api/auth/session", headers })).statusCode).toBe(429);
    database.connection.prepare("UPDATE sessions SET recent_auth_at = '2000-01-01'").run();
    const changeKey = await app.inject({
      method: "DELETE",
      url: "/api/ai/providers/openai/key",
      headers,
    });
    expect(changeKey.statusCode).toBe(429);
    const otherLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload,
      remoteAddress: "192.0.2.3",
    });
    expect(otherLogin.statusCode).toBe(200);
    expect(
      (await app.inject({ url: "/api/auth/session", headers, remoteAddress: "192.0.2.3" }))
        .statusCode,
    ).toBe(200);
    expect((await app.inject({ url: "/api/bootstrap", headers })).statusCode).toBe(200);
    expect(
      (await app.inject({ method: "POST", url: "/api/auth/logout", headers })).statusCode,
    ).toBe(204);
  });

  it("limits repeated reader requests without blocking account access or sign-out", async () => {
    const { app } = await authApp();
    const headers = { cookie: await registerReader(app) };
    for (let i = 0; i < 1_000; i++) {
      const status = await app.inject({ url: "/api/youtube", headers });
      expect(status.statusCode).toBe(200);
    }
    const limited = await app.inject({ url: "/api/bootstrap", headers });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect((await app.inject({ url: "/api/auth/session", headers })).statusCode).toBe(200);
    const logout = await app.inject({ method: "POST", url: "/api/auth/logout", headers });
    expect(logout.statusCode).toBe(204);
  });

  it("limits YouTube sign-in requests without consuming a pending return during cooldown", async () => {
    const database = openTestDatabase(":memory:");
    const auth = createTestAuth(database, {
      rateLimits: { requestsPerIp: { attempts: 2, windowMs: 60_000 } },
    });
    const { app, close } = await createTestApp(database, auth, {
      youtubeOrigin: "http://localhost",
    });
    afterTest(close);
    const headers = { cookie: await registerReader(app) };
    const connect = () => app.inject({ method: "POST", url: "/api/youtube/connect", headers });
    const start = await connect();
    expect(start.statusCode).toBe(200);
    const state = new URL(start.json().url).searchParams.get("state");
    const url = `/api/youtube/callback?state=${state}&error=access_denied`;
    const callback = await app.inject({ url, headers });
    expect(callback.statusCode).toBe(429);
    expect(Number(callback.headers["retry-after"])).toBeGreaterThan(0);
    expect((await connect()).statusCode).toBe(429);
    const retry = await app.inject({ url, headers, remoteAddress: "192.0.2.3" });
    expect(retry.headers.location).toBe("/settings/feeds?youtube=cancelled");
  });

  it("retains earlier failures at a shared address after a successful login", async () => {
    const { app } = await authApp(undefined, {
      rateLimits: { loginPerIp: { attempts: 2, windowMs: 60_000 } },
    });
    await registerReader(app);
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const login = async (username: string, password: string) => {
      const response = await fetch(`${origin}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      await response.body?.cancel();
      return response.status;
    };
    expect(await login("neighbor", "wrong-password")).toBe(401);
    expect(await login("reader", "reader-password")).toBe(200);
    expect(await login("neighbor", "wrong-password")).toBe(401);
    expect(await login("neighbor", "wrong-password")).toBe(429);
  });

  it("returns an accurate retry window when a login cooldown is active", async () => {
    const { app } = await authApp(undefined, {
      rateLimits: {
        loginPerIp: { attempts: 20, windowMs: 60_000 },
        loginPerAccount: { attempts: 2, windowMs: 60_000 },
      },
    });
    await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "reader", password: "reader-password" },
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/auth/login",
            payload: { username: "reader", password: "wrong-password" },
          })
        ).statusCode,
      ).toBe(401);
    }
    const limited = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "reader", password: "wrong-password" },
    });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect(Number(limited.headers["retry-after"])).toBeLessThanOrEqual(60);
  });

  it("requires recent authentication and resumes a sensitive operation", async () => {
    const { app, database } = await authApp("https://reader.example.test");
    const registration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "reader", password: "reader-password" },
    });
    const cookie = cookieFrom(registration.headers["set-cookie"]);
    database.connection
      .prepare("UPDATE sessions SET recent_auth_at = ?")
      .run("2000-01-01T00:00:00.000Z");

    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const reader = webReader(origin, cookie);
    const blocked = await reader.registerPasskey().catch((error: unknown) => error);
    if (!(blocked instanceof ApiError))
      throw new Error("Passkey enrollment did not require a fresh sign-in");
    expect(blocked.status).toBe(428);
    expect(blocked.code).toBe("RECENT_AUTH_REQUIRED");
    const { operationId } = blocked;
    assert(operationId, "The password check needs the operation that requested it");
    const blockedAiCredential = await app.inject({
      method: "PUT",
      url: "/api/ai/providers/openai/key",
      headers: { cookie },
      payload: { apiKey: "sk-test" },
    });
    expect(blockedAiCredential.statusCode).toBe(428);
    expect(blockedAiCredential.json()).toMatchObject({ code: "RECENT_AUTH_REQUIRED" });

    await expect(reader.stepUpPassword(operationId, "wrong-password")).rejects.toMatchObject({
      status: 401,
    });
    await reader.stepUpPassword(operationId, "reader-password");
    const enrollment = await app.inject({
      method: "POST",
      url: "/api/auth/passkeys/options",
      headers: { cookie },
    });
    expect(enrollment.statusCode).toBe(200);
    expect(enrollment.json().options.user.name).toBe("reader");
  });

  it("requires recent authentication for encoded password-change URLs", async () => {
    const { app, database } = await authApp();
    const registration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "reader", password: "reader-password" },
    });
    const cookie = cookieFrom(registration.headers["set-cookie"]);
    database.connection
      .prepare("UPDATE sessions SET recent_auth_at = ?")
      .run("2000-01-01T00:00:00.000Z");

    for (const url of [
      "/api/auth/password",
      "/api/auth/%70assword",
      "/api/%61uth/password",
      "/%61pi/auth/password",
    ]) {
      const response = await app.inject({
        method: "PUT",
        url,
        headers: { cookie },
        payload: { password: "replacement-password" },
      });
      expect(response.statusCode, url).toBe(428);
      expect(response.json()).toMatchObject({ code: "RECENT_AUTH_REQUIRED" });
    }
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "reader", password: "reader-password" },
    });
    expect(login.statusCode).toBe(200);
    const changed = await app.inject({
      method: "PUT",
      url: "/%61pi/auth/%70assword",
      headers: { cookie: cookieFrom(login.headers["set-cookie"]) },
      payload: { password: "replacement-password" },
    });
    expect(changed.statusCode).toBe(204);
  });

  it("keeps the password when it is the account's only sign-in method", async () => {
    const { app } = await authApp();
    const registration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "reader", password: "reader-password" },
    });

    const removed = await app.inject({
      method: "DELETE",
      url: "/api/auth/password",
      headers: { cookie: cookieFrom(registration.headers["set-cookie"]) },
    });
    expect(removed.statusCode).toBe(409);
    expect(removed.json()).toMatchObject({ code: "LAST_SIGN_IN_METHOD" });

    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "reader", password: "reader-password" },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toMatchObject({ user: { hasPassword: true } });
  });

  it("requires a session for encoded API URLs", async () => {
    const { app } = await authApp();
    for (const url of ["/api/bootstrap", "/%61pi/bootstrap", "/api/%62ootstrap"]) {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode, url).toBe(401);
      expect(response.headers["cache-control"]).toBe("no-store");
    }
  });

  it("asks for a fresh sign-in before changing credentials, AI keys, or the account", async () => {
    const { app, database } = await authApp();
    const registration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "reader", password: "reader-password" },
    });
    const headers = {
      cookie: cookieFrom(registration.headers["set-cookie"]),
      "x-feedfold-device": "4f7d6a52-3b8e-4c1d-9a0f-2e6b5c8d7a91",
    };
    database.connection
      .prepare("UPDATE sessions SET recent_auth_at = ?")
      .run("2000-01-01T00:00:00.000Z");

    for (const [method, url] of [
      ["PUT", "/api/auth/password"],
      ["DELETE", "/api/auth/password"],
      ["POST", "/api/auth/passkeys/options"],
      ["POST", "/api/auth/passkeys"],
      ["DELETE", "/api/auth/passkeys/missing"],
      ["DELETE", "/api/auth/account"],
      ["PUT", "/api/ai/providers/openai/key"],
      ["DELETE", "/api/ai/providers/openai/key"],
    ] as const) {
      const response = await app.inject({ method, url, headers, payload: {} });
      expect(response.statusCode, `${method} ${url}`).toBe(428);
      expect(response.json()).toMatchObject({ code: "RECENT_AUTH_REQUIRED" });
    }
    const passkeys = await app.inject({ method: "GET", url: "/api/auth/passkeys", headers });
    expect(passkeys.statusCode).toBe(200);
  });

  it("signs in with an existing Argon2id password and upgrades its cost only after success", async () => {
    const { app, database } = await authApp();
    const username = "returning";
    await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username, password: "temporary-password" },
    });
    // Generated by the previous password provider with a lower memory cost.
    const stored =
      "$argon2id$v=19$m=16384,p=1,t=2$SFwzsh2WahOKtO9D8KwoEw$DSiTq83epPfkTRuQ+Nsn/JVPwlgUaRKXhHwwuc5hWRM";
    database.connection
      .prepare("UPDATE users SET password_hash = ? WHERE username = ?")
      .run(stored, username);
    const current = () => database.auth.findEnabledUser(username)?.passwordHash;
    const login = (password: string) =>
      app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password } });
    expect((await login("wrong-password")).statusCode).toBe(401);
    expect(current()).toBe(stored);
    expect((await login("sunsæt 🪴 reader")).statusCode).toBe(200);
    const upgraded = current();
    expect(upgraded).toMatch(/^\$argon2id\$v=19\$m=19456,/);
    expect((await login("sunsæt 🪴 reader")).statusCode).toBe(200);
    expect(current()).toBe(upgraded);
  });

  it("allows first-run setup, stores an Argon2id hash, and closes account creation", async () => {
    const { app, database } = await authApp("https://reader.example.test");

    expect((await app.inject({ method: "GET", url: "/api/auth/config" })).json()).toEqual({
      registrationAvailable: true,
      registrationMode: "open",
      passkeysAvailable: true,
    });
    const weakPassword = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "reader", password: "too-short" },
    });
    expect(weakPassword.statusCode).toBe(400);

    const registration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "reader", password: "reader-password" },
    });
    expect(registration.statusCode).toBe(201);
    expect(registration.headers["set-cookie"]).toContain("HttpOnly");
    expect(registration.headers["set-cookie"]).toContain("SameSite=Lax");
    expect(registration.headers["set-cookie"]).toContain("Secure");
    expect(registration.headers["strict-transport-security"]).toBe(
      "max-age=31536000; includeSubDomains",
    );
    const cookie = cookieFrom(registration.headers["set-cookie"]);
    const passwordHash = database.connection
      .prepare("SELECT password_hash FROM users WHERE username = 'reader'")
      .pluck()
      .get();
    expect(passwordHash).toEqual(expect.stringMatching(/^\$argon2id\$/));
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/passkeys/options",
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/passkeys/options",
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(200);

    expect((await app.inject({ method: "GET", url: "/api/auth/config" })).json()).toEqual({
      registrationAvailable: false,
      registrationMode: "open",
      passkeysAvailable: true,
    });
    const secondAccount = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "partner", password: "partner-password" },
    });
    expect(secondAccount.statusCode).toBe(403);
    expect(secondAccount.json()).toEqual({ error: "Account creation is closed on this server." });
  });

  it("changes the password, keeps the current session, and ends every other session", async () => {
    const { app } = await authApp();
    const registration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "reader", password: "reader-password" },
    });
    const firstSession = cookieFrom(registration.headers["set-cookie"]);
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "reader", password: "reader-password" },
    });
    const currentSession = cookieFrom(login.headers["set-cookie"]);

    const changed = await app.inject({
      method: "PUT",
      url: "/api/auth/password",
      headers: { cookie: currentSession },
      payload: { password: "new-reader-password" },
    });
    expect(changed.statusCode).toBe(204);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/auth/session",
          headers: { cookie: firstSession },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/auth/session",
          headers: { cookie: currentSession },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: { username: "reader", password: "reader-password" },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: { username: "reader", password: "new-reader-password" },
        })
      ).statusCode,
    ).toBe(200);
  });

  it("deletes an authenticated account, its credentials, sessions, and private state", async () => {
    const { app, database } = await authApp();
    const registration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "reader", password: "reader-password" },
    });
    const currentSession = cookieFrom(registration.headers["set-cookie"]);
    const userId = Number(
      database.connection.prepare("SELECT id FROM users WHERE username = 'reader'").pluck().get(),
    );
    const otherLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "reader", password: "reader-password" },
    });
    const otherSession = cookieFrom(otherLogin.headers["set-cookie"]);
    const timestamp = new Date().toISOString();

    database.connection
      .prepare(
        `INSERT INTO feed_sources (feed_url, source_kind, title, created_at, updated_at)
         VALUES ('https://example.com/feed.xml', 'published', 'Example', ?, ?)`,
      )
      .run(timestamp, timestamp);
    const sourceId = Number(
      database.connection
        .prepare("SELECT id FROM feed_sources WHERE feed_url = 'https://example.com/feed.xml'")
        .pluck()
        .get(),
    );
    database.connection
      .prepare(
        `INSERT INTO folders (user_id, parent_id, name, created_at, updated_at)
         VALUES (?, NULL, 'Saved', ?, ?)`,
      )
      .run(userId, timestamp, timestamp);
    const folderId = Number(database.connection.prepare("SELECT id FROM folders").pluck().get());
    database.connection
      .prepare(
        `INSERT INTO feeds (user_id, source_id, folder_id, title, created_at, updated_at)
         VALUES (?, ?, ?, 'Example', ?, ?)`,
      )
      .run(userId, sourceId, folderId, timestamp, timestamp);
    const feedId = Number(
      database.connection.prepare("SELECT id FROM feeds WHERE title = 'Example'").pluck().get(),
    );
    database.connection
      .prepare(
        `INSERT INTO articles (source_id, external_id, title, discovered_at)
         VALUES (?, 'article-1', 'Example article', ?)`,
      )
      .run(sourceId, timestamp);
    const articleId = Number(database.connection.prepare("SELECT id FROM articles").pluck().get());
    database.connection
      .prepare("INSERT INTO library_articles (user_id,article_id,is_read) VALUES (?,?,1)")
      .run(userId, articleId);
    database.connection
      .prepare(
        `INSERT INTO feed_articles (user_id,feed_id, article_id, delivered_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(userId, feedId, articleId, timestamp);
    database.articles.updateArticleState(userId, articleId, { isSaved: true });
    database.connection
      .prepare(
        `INSERT INTO ignored_feed_articles (feed_id, external_id)
         VALUES (?, 'ignored-article')`,
      )
      .run(feedId);
    database.connection
      .prepare(
        `INSERT INTO rules (
           user_id, name, conditions_json, condition_operator, action, created_at, updated_at
         ) VALUES (?, 'Keep example', '[]', 'and', 'keep', ?, ?)`,
      )
      .run(userId, timestamp, timestamp);
    const ruleId = Number(database.connection.prepare("SELECT id FROM rules").pluck().get());
    database.connection
      .prepare(
        `INSERT INTO article_rule_matches (user_id,feed_id, article_id, rule_id) VALUES (?, ?, ?, ?)`,
      )
      .run(userId, feedId, articleId, ruleId);
    database.connection
      .prepare(
        `INSERT INTO ai_credentials (
           user_id, device_id, provider, encrypted_api_key, created_at, updated_at
         ) VALUES (?, 'desktop', 'openai', 'encrypted-key', ?, ?)`,
      )
      .run(userId, timestamp, timestamp);
    database.connection
      .prepare(
        `INSERT INTO ai_feature_settings (user_id, feature, provider, model, updated_at)
         VALUES (?, 'article_summary', 'openai', 'test-model', ?)`,
      )
      .run(userId, timestamp);
    database.connection
      .prepare(
        `INSERT INTO article_ai_summaries (
           user_id, article_id, prompt_version, source_kind, provider, model,
           summary_text, generated_at
         ) VALUES (?, ?, 1, 'feed', 'openai', 'test-model', 'Summary', ?)`,
      )
      .run(userId, articleId, timestamp);
    database.connection
      .prepare(
        `INSERT INTO article_ai_translations (
           user_id, article_id, target_language, source_kind, prompt_version,
           provider, model, translation_html, generated_at
         ) VALUES (?, ?, 'Polish', 'feed', 1, 'openai', 'test-model', '<p>Tekst</p>', ?)`,
      )
      .run(userId, articleId, timestamp);
    database.connection
      .prepare(
        `INSERT INTO passkeys (
           id, user_id, public_key, counter, device_type, backed_up, transports_json, created_at
         ) VALUES ('passkey-1', ?, x'01', 0, 'singleDevice', 0, '[]', ?)`,
      )
      .run(userId, timestamp);
    database.connection
      .prepare(
        `INSERT INTO auth_challenges (
           id_hash, challenge, kind, user_id, origin, rp_id, expires_at
         ) VALUES ('challenge-1', 'challenge', 'passkey-registration', ?,
                   'https://reader.example.test', 'reader.example.test', ?)`,
      )
      .run(userId, new Date(Date.now() + 60_000).toISOString());
    database.connection
      .prepare(
        `INSERT INTO quota_daily_usage (scope, resource, day, count)
         VALUES (?, 'feed_discovery', date('now'), 1)`,
      )
      .run(`user:${userId}`);

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: "/api/auth/account",
        })
      ).statusCode,
    ).toBe(401);

    database.connection
      .prepare("UPDATE sessions SET recent_auth_at = '2000-01-01T00:00:00.000Z'")
      .run();
    const blocked = await app.inject({
      method: "DELETE",
      url: "/api/auth/account",
      headers: { cookie: currentSession },
    });
    expect(blocked.statusCode).toBe(428);
    const operationId = blocked.json<{ operationId: string }>().operationId;

    const rejected = await app.inject({
      method: "POST",
      url: "/api/auth/step-up/password",
      headers: { cookie: currentSession },
      payload: { operationId, password: "wrong-password" },
    });
    expect(rejected.statusCode).toBe(401);
    expect(database.connection.prepare("SELECT COUNT(*) FROM users").pluck().get()).toBe(1);

    const authenticated = await app.inject({
      method: "POST",
      url: "/api/auth/step-up/password",
      headers: { cookie: currentSession },
      payload: { operationId, password: "reader-password" },
    });
    expect(authenticated.statusCode).toBe(204);

    const deleted = await app.inject({
      method: "DELETE",
      url: "/api/auth/account",
      headers: { cookie: currentSession },
    });
    expect(deleted.statusCode).toBe(204);
    expect(deleted.headers["set-cookie"]).toContain("Max-Age=0");

    for (const table of [
      "users",
      "sessions",
      "settings",
      "folders",
      "feeds",
      "feed_articles",
      "library_articles",
      "ignored_feed_articles",
      "rules",
      "article_rule_matches",
      "ai_credentials",
      "ai_feature_settings",
      "article_ai_summaries",
      "article_ai_translations",
      "passkeys",
      "auth_challenges",
      "auth_operations",
      "quota_daily_usage",
    ]) {
      expect(database.connection.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()).toBe(0);
    }
    expect(database.connection.prepare("SELECT COUNT(*) FROM feed_sources").pluck().get()).toBe(0);
    expect(database.connection.prepare("SELECT COUNT(*) FROM articles").pluck().get()).toBe(0);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/auth/session",
          headers: { cookie: otherSession },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: { username: "reader", password: "reader-password" },
        })
      ).statusCode,
    ).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/auth/config" })).json()).toMatchObject({
      registrationAvailable: true,
      registrationMode: "open",
    });
  });

  it.each(["/api/auth/logout", "/%61pi/auth/logout", "/api/%61uth/logout"])(
    "rejects cross-site state changes at %s without ending the session",
    async (url) => {
      const { app } = await authApp("https://reader.example.test");
      const registration = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: { username: "reader", password: "reader-password" },
      });
      const cookie = cookieFrom(registration.headers["set-cookie"]);
      const rejected = await app.inject({
        method: "POST",
        url,
        headers: {
          cookie,
          origin: "https://attacker.example",
          "sec-fetch-site": "cross-site",
        },
      });
      expect(rejected.statusCode).toBe(403);
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/auth/session",
            headers: { cookie },
          })
        ).statusCode,
      ).toBe(200);
    },
  );
});
