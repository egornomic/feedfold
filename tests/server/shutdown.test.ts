import { Client } from "undici";
import { expect, it } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createTestApp } from "../helpers/app.js";
import { installResponseDelay } from "../helpers/response-delay.js";
import { registerReader } from "../helpers/session.js";

it("finishes a settings save during shutdown without waiting for the reader to disconnect", async () => {
  const database = new AppDatabase(":memory:");
  const { app, close } = await createTestApp(database, new AuthService(database.auth));
  const delay = installResponseDelay(app);
  const cookie = await registerReader(app);
  const reader = new Client(await app.listen({ host: "127.0.0.1", port: 0 }));
  const held = delay("/api/settings");
  try {
    const saved = reader.request({
      method: "PATCH",
      path: "/api/settings",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ singleKeyShortcuts: false }),
    });
    expect(await held.ready).toBe(200);
    let stopped = false;
    const shutdown = close().then(() => {
      stopped = true;
    });
    await expect.poll(() => app.server.listening).toBe(false);
    held.release();
    const response = await saved;
    expect(await response.body.json()).toMatchObject({ singleKeyShortcuts: false });
    await expect.poll(() => stopped).toBe(true);
    await shutdown;
    expect(database.settings.getSettings(1).singleKeyShortcuts).toBe(false);
  } finally {
    held.release();
    await reader.destroy();
    await close();
    database.close();
  }
});
