import { assert, expect, it } from "vitest";
import { WebFeedService } from "../../src/server/features/feeds/web/service.js";
import { serve } from "../helpers/publisher.js";
import { afterTest } from "../helpers/resources.js";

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
  afterTest(() => reader.close());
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
  await expect(reader.extract(events.config)).resolves.toMatchObject({
    parsed: { articles: [{ url: `${url}/jazz` }, { url: `${url}/dance` }] },
  });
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

it("follows one section when a publisher repeats the same HTML id", async () => {
  let featured = false;
  const { url, reader } = await publisher(() => {
    const dance = `<section id="events" aria-label="Dance">
        <article><a href="/ballet">Ballet</a></article>
        <article><a href="/tango">Tango</a></article>
      </section>`;
    const latest = featured ? "Opera" : "Jazz";
    const music = `<section id="events" aria-label="Music">
        <article><a href="/${latest}">${latest}</a></article>
        <article><a href="/piano">Piano</a></article>
      </section>`;
    return `<main>${featured ? music + dance : dance + music}</main>`;
  });
  const analysis = await reader.analyze(1, url);
  const music = analysis.candidates.find(({ label }) => label === "Music");
  assert.isDefined(music);
  expect(music.articles.map(({ title }) => title)).toEqual(["Jazz", "Piano"]);
  featured = true;
  const next = await reader.extract(music.config);
  expect(next.parsed.articles.map(({ title }) => title)).toEqual(["Opera", "Piano"]);
});

async function refreshEvents(reader: WebFeedService, url: string) {
  const { candidates } = await reader.analyze(1, url);
  const events = candidates.find(({ label }) => label === "Events");
  assert.isDefined(events);
  return { events, next: await reader.extract(events.config) };
}

it("keeps menu links out of the selected cards on preview and refresh", async () => {
  const { url, reader } = await publisher(
    () => `
    <section aria-label="Events">
      <div class="card"><a href="/dance">Ballet</a></div>
      <div class="card" role="navigation"><a href="/tickets">Tickets</a></div>
      <div class="card"><a href="/jazz">Jazz</a></div>
      <div class="card sidebar"><a href="/contact">Contact us</a></div>
    </section>`,
  );
  const { events, next } = await refreshEvents(reader, url);
  expect(events.articles.map(({ title }) => title)).toEqual(["Ballet", "Jazz"]);
  expect(next.parsed.articles.map(({ title }) => title)).toEqual(["Ballet", "Jazz"]);
});

it("finds event titles linked after an email address", async () => {
  const { url, reader } = await publisher(
    () => `
    <ul aria-label="Venues"><li><a href="/park">Park</a></li><li><a href="/hall">Hall</a></li></ul>
    <section aria-label="Events">
      <article><a href="mailto:ann@example.com">Contact Ann</a>
        <h2><a href="/ballet">Ballet</a></h2></article>
      <article><a href="mailto:mo@example.com">Contact Mo</a>
        <a href="/jazz">Jazz</a></article>
    </section>`,
  );
  const { events, next } = await refreshEvents(reader, url);
  expect(events.articles.map(({ title }) => title)).toEqual(["Ballet", "Jazz"]);
  expect(next.parsed.articles.map(({ url }) => url)).toEqual([`${url}/ballet`, `${url}/jazz`]);
});
