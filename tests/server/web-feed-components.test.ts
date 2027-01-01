import { assert, expect, it, onTestFinished } from "vitest";
import { WebFeedService } from "../../src/server/features/feeds/web/service.js";
import { serve } from "../helpers/publisher.js";

async function publisher(body: () => string) {
  const url = await serve((request, response) => {
    if (request.url === "/live") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.write("[");
      return;
    }
    response.setHeader("Content-Type", "text/html");
    response.end(`<!doctype html><title>Arts centre</title>${body()}`);
  });
  const reader = new WebFeedService({
    allowPrivateNetworks: true,
    settleQuietMs: 50,
    settleTimeoutMs: 500,
  });
  onTestFinished(() => reader.close());
  return { url, reader };
}

it("discovers and refreshes the event list inside nested web components", async () => {
  let highlights = `<section><article><a href="/news">News</a></article><article><a href="/tours">Tours</a></article></section>`;
  const { url, reader } = await publisher(
    () => `${highlights}<events-page></events-page>
    <script>
      fetch("/live");
      const page = document.querySelector("events-page").attachShadow({mode:"open"});
      page.innerHTML = "<event-list></event-list>";
      const list = page.querySelector("event-list").attachShadow({mode:"open"});
      list.innerHTML = '<section id="events" aria-label="This week"><article><a href="/jazz">Jazz night</a></article><article><a href="/dance">Dance class</a></article></section>';
    </script>`,
  );
  const analysis = await reader.analyze(1, url);
  const events = analysis.candidates.find(({ label }) => label === "This week");
  assert.isDefined(events);
  expect(events.articles.map((item) => item.title)).toEqual(["Jazz night", "Dance class"]);
  expect(reader.snapshot(1, analysis.snapshotId)).toContain("Dance class");
  highlights = "";
  const updating = reader.extract(events.config);
  await expect(updating).resolves.toMatchObject({ matchCount: 2 });
  const refreshed = await updating;
  expect(refreshed.parsed.articles.map((item) => item.url)).toEqual([
    `${url}/jazz`,
    `${url}/dance`,
  ]);
});

it("excludes hidden cards and whole hidden lists from suggestions and subsequent updates", async () => {
  const { url, reader } = await publisher(
    () => `<style>.archived {display:none}</style>
    <main>
     <section aria-label="Performances">
      <article><a href="/first">Monday</a></article>
      <article class="archived"><a href="/cancelled">Cancelled show</a></article>
      <article><a href="/next">Friday</a></article>
     </section>
     <section aria-label="Last month" class="archived">
      <article><a href="/old">Old show</a></article>
      <article><a href="/older">Older show</a></article>
     </section>
    </main>`,
  );
  const analysis = await reader.analyze(1, url);
  expect(analysis.candidates.map((item) => item.label)).toEqual(["Performances"]);
  const selection = analysis.candidates[0];
  assert.isDefined(selection);
  expect(selection.articles.map((item) => item.title)).toEqual(["Monday", "Friday"]);
  const refreshed = await reader.extract(selection.config);
  expect(refreshed.parsed.articles.map((item) => item.title)).toEqual(["Monday", "Friday"]);
});
