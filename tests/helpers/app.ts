import type { FastifyInstance } from "fastify";
import { expect } from "vitest";
import { createApp } from "../../src/server/app.js";
import type { AppDatabase } from "../../src/server/database.js";
import type { AuthService } from "../../src/server/features/auth/service.js";
import { ExtractionQueue } from "../../src/server/features/extraction/queue.js";
import { DefaultFeedSourceLoader } from "../../src/server/features/feeds/source-loader.js";
import { FeedRefreshService } from "../../src/server/features/refresh/service.js";
import type { fetchPublic } from "../../src/server/network/public.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { createTestYouTube } from "./youtube.js";

export function cookieFrom(setCookie: string | string[] | undefined): string {
  const value = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  const cookie = value?.split(";", 1)[0];
  if (!cookie) throw new Error("Expected a session cookie");
  return cookie;
}

export async function registerReader(app: FastifyInstance, username = "reader") {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { username, password: "reader-password" },
  });
  expect(response.statusCode).toBe(201);
  return cookieFrom(response.headers["set-cookie"]);
}

type TestAppOptions = Pick<
  Parameters<typeof createApp>[0],
  "staticDir" | "demoDir" | "publicOrigin" | "logger"
> & { youtubeOrigin?: string; fetchSource?: typeof fetchPublic };

export async function createTestApp(
  database: AppDatabase,
  authService: AuthService,
  { youtubeOrigin, fetchSource, ...options }: TestAppOptions = {},
) {
  const extraction = new ExtractionQueue(database.extractions, 1, 1_000);
  const refresh = new FeedRefreshService(
    database.feeds,
    new DefaultFeedSourceLoader(
      (task) => database.feeds.runOutbound(task),
      1_000,
      undefined,
      fetchSource,
    ),
    1,
  );
  const youtube = youtubeOrigin ? createTestYouTube(database, refresh, youtubeOrigin) : undefined;
  const services = createApplicationServices({
    credentialCipher: null,
    database,
    extractionQueue: extraction,
    refreshService: refresh,
  });
  const app = await createApp({
    ...services,
    authService,
    ...options,
    ...(youtube && { youtubeService: youtube.service }),
  });

  return {
    app,
    refresh,
    youtube,
    async close() {
      await app.close();
      await Promise.all([refresh.stop(), extraction.stop(), services.webFeedService.close()]);
    },
  };
}
