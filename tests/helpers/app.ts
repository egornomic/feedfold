import { createApp } from "../../src/server/app.js";
import type { AppDatabase } from "../../src/server/database.js";
import type { createAiProviders } from "../../src/server/features/ai/providers.js";
import { AiService } from "../../src/server/features/ai/service.js";
import type { AuthService } from "../../src/server/features/auth/service.js";
import type { PublisherFetch } from "../../src/server/network/publisher.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { serverPolicy } from "../../src/server/service-policy.js";
import { afterTest, temporaryPath } from "./resources.js";
import { createTestAuth, registerReader } from "./session.js";
import { openTestDatabase } from "./storage.js";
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
    close: () => app.close(),
  };
}

export async function openPublisherReader(file = temporaryPath()) {
  const database = openTestDatabase(file, 30, serverPolicy({ articleExtractionsConcurrent: 1 }));
  const { services, close } = await createTestApp(database, createTestAuth(database), {
    fetchSource: fetch,
  });
  afterTest(close);
  return services;
}

export async function openReaderWithShortsFilter() {
  const database = openTestDatabase(":memory:");
  const { app, youtube, close } = await createTestApp(database, createTestAuth(database), {
    youtubeOrigin: "http://localhost",
  });
  afterTest(close);
  const headers = { cookie: await registerReader(app) };
  if (!youtube) throw new Error("Missing YouTube service");
  youtube.connect(1);
  youtube.service.createShortsRule(1);
  return { app, database, headers, youtube };
}
