import { onTestFinished } from "vitest";
import type { FeedClients } from "../../src/server/features/feeds/source-loader.js";
import { WebFeedService } from "../../src/server/features/feeds/web/service.js";
import { PublisherClient } from "../../src/server/network/publisher.js";
import type { QuotaService } from "../../src/server/quota.js";

export function localFeedClients(
  quotas: QuotaService,
  timeoutMs = 2_000,
  webFeeds?: WebFeedService,
): FeedClients {
  const web = webFeeds ?? new WebFeedService({ quotas });
  if (!webFeeds) onTestFinished(() => web.close());
  return { publisher: new PublisherClient(fetch, quotas), web, timeoutMs };
}
