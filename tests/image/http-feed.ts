import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { discoverFeed } from "../../src/server/features/feeds/discovery.js";
import { PinnedPublicProxy } from "../../src/server/network/proxy.js";
import { PublisherClient } from "../../src/server/network/publisher.js";

// The build container has its own loopback interface and no external network.
const proxy = new PinnedPublicProxy(2_000, async () => ({ address: "127.0.0.1", family: 4 }));
const publisher = new PublisherClient(proxy.fetch);
const servers = [80, 443].map((port) => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/rss+xml" });
    response.end(`<rss version="2.0"><channel><title>Edition from port ${port}</title>
      <link>http://publisher.test</link><description>News</description>
      <item><title>Monday</title><link>http://publisher.test/1</link></item>
    </channel></rss>`);
  });
  return server.listen(port, "127.0.0.1");
});
try {
  await Promise.all(servers.map((server) => once(server, "listening")));
  const result = await discoverFeed("http://publisher.test/rss", 5_000, publisher);
  assert.equal(result.kind, "published");
  assert.equal(result.preview.title, "Edition from port 80");
} finally {
  await proxy.close();
  for (const server of servers) server.close();
}
