import { chromium, type Page } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createTestApp } from "../helpers/app.js";
import { createPasskey, enableVirtualPasskeys } from "../helpers/passkeys.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function signup(registrationMode: "open" | "invite") {
  const database = new AppDatabase(":memory:");
  cleanups.push(() => database.close());
  const auth = new AuthService(database.auth, 20, {
    registrationMode,
    maxAccounts: registrationMode === "invite" ? 2 : 1,
  });
  let inviteCode: string | undefined;
  if (registrationMode === "invite") {
    const owner = await new AuthService(database.auth).register("owner", "reader-password");
    if (!owner) throw new Error("Owner setup failed");
    inviteCode = auth.invitations.create(owner.user.id).code;
  }
  const { app, close } = await createTestApp(database, auth);
  cleanups.push(close);
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const browser = await chromium.launch({ headless: true });
  cleanups.push(() => browser.close());
  const page = await browser.newPage({ baseURL: origin.replace("127.0.0.1", "localhost") });
  const addAuthenticator = await enableVirtualPasskeys(page);
  await page.goto("/health");
  const { request } = page;
  const pending = await request.post("/api/auth/register/passkey/options", {
    data: { username: "passkey-reader", inviteCode },
  });
  expect(pending.status()).toBe(200);
  const { options, registrationId } = await pending.json();
  expect(Buffer.from(options.user.id, "base64url")).toHaveLength(32);
  const available = async () =>
    (await (await request.get("/api/auth/config")).json()).registrationAvailable;
  expect(await available()).toBe(true);
  const data = { registrationId, response: await createPasskey(page, options) };
  const complete = () => request.post("/api/auth/register/passkey", { data });
  const registered = await complete();
  expect(registered.status()).toBe(201);
  expect(await available()).toBe(false);
  return { page, request, database, addAuthenticator, complete, account: await registered.json() };
}

async function authenticate(page: Page, operationId?: string) {
  const path = operationId ? "/api/auth/step-up/passkey" : "/api/auth/passkey";
  const pending = await page.request.post(
    `${path}/options`,
    operationId ? { data: { operationId } } : {},
  );
  expect(pending.status()).toBe(200);
  const { options, ceremonyId } = await pending.json();
  const response = await page.evaluate(async (options) => {
    const credential = await navigator.credentials.get({
      publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
    });
    if (!(credential instanceof PublicKeyCredential)) throw new Error("Passkey sign-in failed");
    return credential.toJSON();
  }, options);
  return () => page.request.post(path, { data: { ceremonyId, response } });
}

describe("passkey authentication", () => {
  it("signs in without a username or password and rejects replayed registration and login responses", async () => {
    const { page, request, account, complete } = await signup("open");
    expect(account).toMatchObject({
      readerVersion: expect.any(String),
      user: {
        id: expect.stringMatching(/^[a-f0-9]{32}$/),
        username: "passkey-reader",
        hasPassword: false,
      },
    });
    expect((await complete()).status()).toBe(403);
    expect((await (await request.get("/api/bootstrap")).json()).feeds).toEqual([]);

    const logout = () => request.post("/api/auth/logout");
    const session = () => request.get("/api/auth/session");
    await logout();
    expect((await session()).status()).toBe(401);
    const login = await authenticate(page);
    const signedIn = await login();
    expect(signedIn.status()).toBe(200);
    expect(await signedIn.json()).toEqual(account);
    expect(await (await session()).json()).toEqual(account);
    await logout();
    expect((await login()).status()).toBe(401);
    expect((await session()).status()).toBe(401);
  });

  it("reports full storage during passkey sign-in and accepts the same passkey once space is available", async () => {
    const { page, database } = await signup("open");
    // Limit SQLite to the pages already in use. Each new sign-in needs a session.
    const sqlite = database.connection;
    sqlite.exec("VACUUM");
    const pages = sqlite.pragma("page_count", { simple: true });
    sqlite.pragma(`max_page_count = ${pages}`);
    const signIn = async () => (await authenticate(page))();
    let result = await signIn();
    while (result.ok()) result = await signIn();
    expect(result.status()).toBe(507);
    expect(await result.json()).toMatchObject({ code: "quota_exceeded" });

    sqlite.pragma(`max_page_count = ${Number(pages) + 32}`);
    expect((await signIn()).status()).toBe(200);
  });

  it("requires a fresh passkey check to add another device and protects an invited reader's last way in", async () => {
    const { page, request, database, addAuthenticator } = await signup("invite");
    const passkeys = async () => (await request.get("/api/auth/passkeys")).json();
    const [original] = (await passkeys()).passkeys;
    const originalPath = `/api/auth/passkeys/${encodeURIComponent(original.id)}`;
    const name = "MacBook Touch ID";
    const renamed = await request.patch(originalPath, { data: { name } });
    expect(renamed.status()).toBe(200);
    expect(await passkeys()).toEqual({
      passkeys: [expect.objectContaining({ id: original.id, name })],
      hasPassword: false,
    });
    await addAuthenticator("usb");
    database.connection
      .prepare("UPDATE sessions SET recent_auth_at = '2000-01-01T00:00:00.000Z'")
      .run();
    const addDevice = () => request.post("/api/auth/passkeys/options");
    const blocked = await addDevice();
    expect(blocked.status()).toBe(428);
    const { code, operationId } = await blocked.json();
    expect(code).toBe("RECENT_AUTH_REQUIRED");
    const verify = await authenticate(page, operationId);
    expect((await verify()).status()).toBe(204);
    const resumed = await addDevice();
    expect(resumed.status()).toBe(200);
    const { options, ceremonyId } = await resumed.json();
    const added = await request.post("/api/auth/passkeys", {
      data: { ceremonyId, response: await createPasskey(page, options) },
    });
    expect(added.status()).toBe(201);
    const devices = (await passkeys()).passkeys;
    expect(devices).toHaveLength(2);
    expect(devices).toContainEqual(
      expect.objectContaining({ name, lastUsedAt: expect.any(String) }),
    );
    expect((await request.delete(originalPath)).status()).toBe(204);
    const [remaining] = (await passkeys()).passkeys;
    expect(remaining.id).not.toBe(original.id);
    expect(
      (await request.delete(`/api/auth/passkeys/${encodeURIComponent(remaining.id)}`)).status(),
    ).toBe(409);
    expect((await passkeys()).passkeys).toEqual([remaining]);
    expect((await request.get("/api/auth/session")).status()).toBe(200);
  });
});
