import { JSDOM } from "jsdom";
import { assert, describe, expect, it, onTestFinished } from "vitest";
import {
  parseWebFeedSelectionMessage,
  webFeedHighlightMessage,
} from "../../src/client/features/feeds/web-feed-selection.js";
import { analyzeWebFeedDocument } from "../../src/server/features/feeds/web/dom.js";
import { createWebFeedSnapshot } from "../../src/server/features/feeds/web/snapshot.js";

describe("web-feed snapshot sanitization", () => {
  it("creates an inert, selectable copy of an analyzed document", async () => {
    const source = new JSDOM(
      `<!doctype html>
        <html>
          <head>
            <link rel="stylesheet" href="/fixture.css">
            <meta http-equiv="refresh" content="0; url=/elsewhere">
          </head>
          <body onload="window.compromised = true">
            <main>
              <article class="card">
                <h2><a href="/one" ping="/track">One</a></h2>
                <img src="/one.jpg" srcset="/one-2x.jpg 2x" alt="">
              </article>
              <article class="card">
                <h2><a href="/two">Two</a></h2>
                <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" alt="">
              </article>
            </main>
            <form action="/subscribe"><input autofocus><button>Subscribe</button></form>
            <iframe src="/embedded"></iframe>
            <script>window.compromised = true</script>
          </body>
        </html>`,
      { url: "https://example.com/" },
    );
    const candidates = analyzeWebFeedDocument(
      source.window.document,
      "https://example.com/",
    ).candidates;
    const [firstCandidate] = candidates;
    assert.isDefined(firstCandidate);
    const token = "snapshot-message-token";

    const html = createWebFeedSnapshot(source.window.document, candidates, token);

    const preview = new JSDOM(html, {
      runScripts: "dangerously",
      url: "https://preview.invalid/",
    });
    onTestFinished(() => {
      preview.window.close();
      source.window.close();
    });
    const { document } = preview.window;
    expect(preview.window.compromised).toBeUndefined();
    expect(
      document.querySelector(
        'link, iframe, meta[http-equiv="refresh"], form[action], a[href], [ping], [onload], [srcset]',
      ),
    ).toBeNull();
    expect(document.querySelector('img[src]:not([src^="data:"])')).toBeNull();
    const policy = document.querySelector<HTMLMetaElement>(
      'meta[http-equiv="Content-Security-Policy"]',
    );
    expect(policy?.content.split(";").map((directive) => directive.trim())).toEqual(
      expect.arrayContaining([
        "default-src 'none'",
        "img-src data: blob:",
        "font-src data:",
        "style-src 'unsafe-inline'",
        "connect-src 'none'",
        "form-action 'none'",
      ]),
    );

    const nextMessage = () =>
      new Promise<unknown>((resolve) =>
        preview.window.addEventListener("message", (event) => resolve(event.data), { once: true }),
      );
    const firstSelectable = document.querySelector<HTMLButtonElement>('button[aria-label*="One"]');
    assert(firstSelectable);
    const candidateIds = new Set(candidates.map(({ candidate }) => candidate.id));
    const selected = nextMessage();
    firstSelectable.click();
    const message = await selected;
    expect(parseWebFeedSelectionMessage(message, token, candidateIds)).toEqual({
      kind: "select",
      candidateId: firstCandidate.candidate.id,
    });
    expect(parseWebFeedSelectionMessage(message, "new-snapshot", candidateIds)).toBeNull();
    expect(parseWebFeedSelectionMessage(message, token, new Set(["different-group"]))).toBeNull();
    const highlight = webFeedHighlightMessage(token, firstCandidate.candidate.id);
    expect(parseWebFeedSelectionMessage(highlight, token, candidateIds)).toBeNull();
    expect(firstSelectable.ariaPressed).toBe("true");

    const cleared = nextMessage();
    preview.window.dispatchEvent(new preview.window.KeyboardEvent("keydown", { key: "Escape" }));
    expect(parseWebFeedSelectionMessage(await cleared, token, candidateIds)).toEqual({
      kind: "select",
      candidateId: null,
    });
    expect(firstSelectable.ariaPressed).toBe("false");

    for (const candidateId of [firstCandidate.candidate.id, null]) {
      preview.window.dispatchEvent(
        new preview.window.MessageEvent("message", {
          source: preview.window.parent,
          data: webFeedHighlightMessage(token, candidateId),
        }),
      );
      expect(firstSelectable.ariaPressed).toBe(String(candidateId !== null));
    }
  });
});
