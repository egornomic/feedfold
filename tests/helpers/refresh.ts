import { XMirrors } from "../../src/server/content/x-mirrors.js";
import { AppDatabase } from "../../src/server/database.js";
import { discoverFeed } from "../../src/server/features/feeds/discovery.js";
import { FeedRefreshService } from "../../src/server/features/feeds/refresh.js";
import type { FeedService } from "../../src/server/features/feeds/service.js";
import type { FeedClients } from "../../src/server/features/feeds/source-loader.js";
import { WebFeedService } from "../../src/server/features/feeds/web/service.js";
import { XThreads } from "../../src/server/features/feeds/x/thread.js";
import { PublisherClient } from "../../src/server/network/publisher.js";
import type { QuotaService } from "../../src/server/quota.js";
import { afterTest, temporaryPath } from "./resources.js";

export async function previewFeed(feeds: FeedService, userId: number, address: string) {
  const result = await discoverFeed(address, 2_000, new PublisherClient(fetch), { userId, feeds });
  if (result.kind !== "published") throw new Error("Missing published feed preview");
  return result.preview;
}

export function localFeedClients(
  quotas: QuotaService,
  timeoutMs = 2_000,
  webFeeds?: WebFeedService,
): FeedClients {
  const web = webFeeds ?? new WebFeedService({ quotas });
  if (!webFeeds) afterTest(() => web.close());
  return {
    publisher: new PublisherClient(fetch, quotas),
    web,
    xThreads: new XThreads(),
    timeoutMs,
  };
}

export function openPollingReader({
  web,
  maxPending,
  origins,
}: {
  web?: WebFeedService;
  maxPending?: number;
  origins?: string;
} = {}) {
  const path = temporaryPath();
  const open = (mirrors: XMirrors) => new AppDatabase(path, 10, undefined, mirrors);
  let database = open(new XMirrors(origins));
  const service = () =>
    new FeedRefreshService(database, localFeedClients(database.quotas, 2_000, web), 1, maxPending);
  let refresh = service();
  afterTest(async () => {
    await refresh.stop();
    database.close();
  });
  return {
    get database() {
      return database;
    },
    get refresh() {
      return refresh;
    },
    async restart(urls?: string) {
      const mirrors = urls === undefined ? database.xMirrors : new XMirrors(urls);
      await refresh.stop();
      database.close();
      database = open(mirrors);
      refresh = service();
    },
    async check(ids: number[], scheduled = false) {
      if (scheduled) refresh.requestScheduled(ids);
      else refresh.request(ids);
      await refresh.waitForIdle();
    },
  };
}
