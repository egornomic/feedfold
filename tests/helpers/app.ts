import { createApp } from "../../src/server/app.js";
import type { AppDatabase } from "../../src/server/database.js";
import type { AuthService } from "../../src/server/features/auth/service.js";
import { ExtractionQueue } from "../../src/server/features/extraction/queue.js";
import { DefaultFeedSourceLoader } from "../../src/server/features/feeds/source-loader.js";
import { FeedRefreshService } from "../../src/server/features/refresh/service.js";
import type { fetchPublic } from "../../src/server/network/public.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { createTestYouTube } from "./youtube.js";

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
    database,
    new DefaultFeedSourceLoader(
      (task) => database.quotas.runOutbound(task),
      1_000,
      undefined,
      fetchSource,
    ),
    1,
  );
  const youtube = youtubeOrigin ? createTestYouTube(database, youtubeOrigin) : undefined;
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
