import { createApp } from "../../src/server/app.js";
import type { AppDatabase } from "../../src/server/database.js";
import type { createAiProviders } from "../../src/server/features/ai/providers.js";
import { AiService } from "../../src/server/features/ai/service.js";
import type { AuthService } from "../../src/server/features/auth/service.js";
import type { PublisherFetch } from "../../src/server/network/publisher.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { createTestYouTube } from "./youtube.js";

type TestAppOptions = Pick<Parameters<typeof createApplicationServices>[0], "webFeed"> &
  Pick<Parameters<typeof createApp>[0], "staticDir" | "demoDir" | "publicOrigin" | "logger"> & {
    aiProviders?: ReturnType<typeof createAiProviders>;
    youtubeOrigin?: string;
    fetchSource?: PublisherFetch;
  };

export async function createTestApp(
  database: AppDatabase,
  authService: AuthService,
  { youtubeOrigin, fetchSource, webFeed, aiProviders, ...options }: TestAppOptions = {},
) {
  const youtube = youtubeOrigin ? createTestYouTube(database, youtubeOrigin) : undefined;
  const services = createApplicationServices({
    credentialCipher: null,
    database,
    ...(webFeed && { webFeed }),
    ...(aiProviders && {
      aiService: new AiService(database, { credentialCipher: null, providers: aiProviders }),
    }),
    ...(fetchSource && { feedFetcher: fetchSource }),
  });
  const app = await createApp({
    ...services,
    authService,
    ...options,
    ...(youtube && { youtubeService: youtube.service }),
  });

  return {
    app,
    services,
    refresh: services.refreshService,
    extraction: services.extractionQueue,
    youtube,
    async close() {
      await app.close();
      await Promise.all([services.refreshService.stop(), services.extractionQueue.stop()]);
      await services.webFeedService.close();
    },
  };
}
