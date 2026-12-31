import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createTestApp } from "../helpers/app.js";

describe("app hosting", () => {
  const securityContact =
    "Contact: https://example.test/private-report\nExpires: 2027-01-01T00:00:00Z\n";
  let directory: string;
  let app: FastifyInstance;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "feedfold-static-hosting-test-"));
    const staticDirectory = join(directory, "client");
    const demoDirectory = join(directory, "demo");
    await mkdir(join(staticDirectory, "assets"), { recursive: true });
    await mkdir(join(staticDirectory, ".well-known"));
    await mkdir(join(staticDirectory, "legal"));
    await mkdir(join(demoDirectory, "assets"), { recursive: true });
    await Promise.all([
      writeFile(join(staticDirectory, "index.html"), "<head></head><main>feedfold shell</main>"),
      copyFile(new URL("../../public/og.png", import.meta.url), join(staticDirectory, "og.png")),
      writeFile(join(staticDirectory, ".well-known", "security.txt"), securityContact),
      writeFile(join(staticDirectory, "legal", "privacy.html"), "<main>privacy page</main>"),
      writeFile(join(staticDirectory, "legal", "terms.html"), "<main>terms page</main>"),
      writeFile(join(staticDirectory, "assets", "app.css"), "body { color: green; }"),
      writeFile(join(staticDirectory, "assets", "app-aB12_3-4.js"), "export default 1;"),
      writeFile(join(staticDirectory, "sw.js"), "self.addEventListener('fetch', () => {});"),
      writeFile(join(demoDirectory, "index.html"), "<main>feedfold demo</main>"),
      writeFile(join(demoDirectory, "assets", "app.css"), "body { color: blue; }"),
      writeFile(join(demoDirectory, "assets", "app-12345678.css"), "body { color: blue; }"),
    ]);

    const database = new AppDatabase(":memory:");
    const auth = new AuthService(database.auth);
    const local = await createTestApp(database, auth, {
      staticDir: staticDirectory,
      demoDir: demoDirectory,
    });
    app = local.app;
    return async () => {
      await local.close();
      database.close();
      await rm(directory, { recursive: true, force: true });
    };
  });

  it("delivers the same asset using the client's preferred encoding", async () => {
    const download = (encoding: string) =>
      app.inject({ url: "/assets/app.css", headers: { "accept-encoding": encoding } });
    const plain = await download("gzip;q=0.1, identity;q=1");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.headers.vary).toBe("Accept-Encoding");
    const compressed = await download("gzip");
    expect(compressed.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(compressed.rawPayload)).toEqual(plain.rawPayload);
    const weighted = await download("GZip  ;  Q=0.8, identity ; q=0.5");
    expect(weighted.headers["content-encoding"]).toBe("gzip");
    const excluded = await download("*, gzip  ;  q=0");
    expect(excluded.rawPayload).toEqual(plain.rawPayload);
  });

  it("keeps the public cover separate from a returning visitor's cached page", async () => {
    const anonymous = await app.inject({ url: "/" });
    const headers = { "accept-encoding": "gzip" };
    const cover = await app.inject({ url: "/", headers });
    const returning = await app.inject({
      url: "/",
      headers: { ...headers, cookie: "feedfold_session=expired" },
    });
    for (const response of [anonymous, cover, returning]) {
      expect(response.headers.vary?.split(/,\s*/)).toEqual(
        expect.arrayContaining(["Cookie", "Accept-Encoding"]),
      );
    }
    expect(gunzipSync(cover.rawPayload)).toEqual(anonymous.rawPayload);
    const sessionCheck = 'link[rel="preload"][href="/api/auth/session"]';
    const guest = new JSDOM(anonymous.body).window.document;
    const visitor = new JSDOM(gunzipSync(returning.rawPayload)).window.document;
    expect(guest.querySelector(sessionCheck)).toBeNull();
    expect(visitor.querySelector(sessionCheck)).not.toBeNull();
  });

  it("keeps byte ranges and cache revalidation intact when gzip is available", async () => {
    const url = "/assets/app.css";
    const original = await app.inject({ url });
    const partial = await app.inject({
      url,
      headers: { range: "bytes=0-3", "accept-encoding": "gzip" },
    });
    expect(partial.statusCode).toBe(206);
    expect(partial.body).toBe("body");
    expect(partial.headers["content-range"]).toBe(`bytes 0-3/${original.rawPayload.length}`);

    const unchanged = await app.inject({
      url,
      headers: { "if-none-match": String(original.headers.etag), "accept-encoding": "gzip" },
    });
    expect(unchanged.statusCode).toBe(304);
    expect(unchanged.body).toBe("");
  });

  it("omits public addresses on an unconfigured host", async () => {
    const robots = await app.inject({ url: "/robots.txt" });
    expect(robots.body).toBe("User-agent: *\nAllow: /\n");
    const page = await app.inject({ url: "/" });
    expect(
      JSDOM.fragment(page.body).querySelector(
        'link[rel="canonical"], meta[property="og:url"], meta[property="og:image"]',
      ),
    ).toBeNull();
  });

  it("uses the configured homepage and preview for crawlers and shared reader links", async () => {
    const database = new AppDatabase(":memory:");
    const hosted = await createTestApp(database, new AuthService(database.auth), {
      staticDir: join(directory, "client"),
      publicOrigin: "https://reader.example",
    });
    try {
      const robots = await hosted.app.inject({ url: "/robots.txt" });
      expect(robots.headers["content-type"]).toContain("text/plain");
      expect(robots.headers["cache-control"]).toBe("no-cache");
      expect(robots.body).toBe(
        "User-agent: *\nAllow: /\nSitemap: https://reader.example/sitemap.xml\n",
      );
      const preview = await hosted.app.inject({ url: "/og.png" });
      expect(preview.headers["content-type"]).toBe("image/png");
      for (const url of ["/", "/feeds/7/all?q=sqlite"]) {
        const response = await hosted.app.inject({ url });
        const document = JSDOM.fragment(response.body);
        const canonical = document.querySelectorAll('link[rel="canonical"]');
        expect([...canonical].map((link) => link.getAttribute("href"))).toEqual([
          "https://reader.example/",
        ]);
        const meta = (key: string) =>
          document.querySelector(`meta[property="${key}"]`)?.getAttribute("content");
        expect(meta("og:url")).toBe("https://reader.example/");
        expect(meta("og:image")).toBe("https://reader.example/og.png");
        expect(document.querySelector('meta[name="twitter:image"]')?.getAttribute("content")).toBe(
          "https://reader.example/og.png",
        );
        expect(meta("og:image:width")).toBe(String(preview.rawPayload.readUInt32BE(16)));
        expect(meta("og:image:height")).toBe(String(preview.rawPayload.readUInt32BE(20)));
      }
    } finally {
      await hosted.close();
      database.close();
    }
  });

  it.each(["/", "/index.html", "/privacy", "/terms", "/demo/", "/demo/index.html"])(
    "keeps the public page %s discoverable",
    async (url) => {
      for (const method of ["GET", "HEAD"] as const) {
        const page = await app.inject({ method, url });
        expect(page.statusCode).toBe(200);
        expect(page.headers["x-robots-tag"]).toBeUndefined();
      }
    },
  );

  it("caches versioned assets but revalidates the service worker and unversioned assets", async () => {
    for (const url of ["/assets/app-aB12_3-4.js", "/demo/assets/app-12345678.css"]) {
      const versioned = await app.inject({ method: "GET", url });
      expect(versioned.statusCode).toBe(200);
      expect(versioned.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    }
    const serviceWorker = await app.inject({ method: "GET", url: "/sw.js" });
    expect(serviceWorker.headers["cache-control"]).toBe("no-cache");

    const asset = await app.inject({ method: "GET", url: "/assets/app.css" });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["content-type"]).toContain("text/css");
    expect(asset.body).toBe("body { color: green; }");
    expect(asset.headers["cache-control"]).toBe("public, max-age=0");
    expect(asset.headers["x-robots-tag"]).toBeUndefined();

    const demoAsset = await app.inject({ url: "/demo/assets/app.css" });
    expect(demoAsset.body).toBe("body { color: blue; }");
  });

  it("redirects the demo to a directory so relative asset links work", async () => {
    const redirect = await app.inject({ url: "/demo" });
    expect(redirect.statusCode).toBe(308);
    expect(redirect.headers.location).toBe("/demo/");
  });

  it("serves the security reporting file as plain text for browsers and file consumers", async () => {
    for (const accept of ["*/*", "text/plain", "text/html"]) {
      const security = await app.inject({
        method: "GET",
        url: "/.well-known/security.txt",
        headers: { accept },
      });
      expect(security.statusCode).toBe(200);
      expect(security.headers["content-type"]).toBe("text/plain; charset=utf-8");
      expect(security.headers["cache-control"]).toBe("no-cache");
      expect(security.body).toBe(securityContact);
    }
    const securityHead = await app.inject({ method: "HEAD", url: "/.well-known/security.txt" });
    expect(securityHead.statusCode).toBe(200);
    expect(securityHead.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(securityHead.body).toBe("");
  });

  it.each([
    "/articles/all/",
    "/articles/123",
    "/feeds/add/https%3A%2F%2Fexample.com%2Ffeed.xml",
    "/feeds/add/https://example.com/news/feed.xml",
    "/folders/42/read?q=sqlite",
    "/rules/hidden?feed=7",
    "/settings/account",
  ])("serves %s from the right app without indexing private pages", async (path) => {
    for (const [url, shell] of [
      [path, "feedfold shell"],
      [`/demo${path}`, "feedfold demo"],
    ] as const) {
      const page = await app.inject({ url });
      expect(page.statusCode).toBe(200);
      expect(JSDOM.fragment(page.body).querySelector("main")?.textContent).toBe(shell);
      expect(page.headers["content-type"]).toContain("text/html");
      expect(page.headers["cache-control"]).toBe("no-cache");
      expect(page.headers["x-robots-tag"]).toBe("noindex");
      const head = await app.inject({ method: "HEAD", url });
      expect(head.statusCode).toBe(200);
      expect(head.headers["content-length"]).toBe(page.headers["content-length"]);
      expect(head.headers["x-robots-tag"]).toBe("noindex");
      expect(head.body).toBe("");
    }
  });

  it.each([
    "/.well-known/missing.txt",
    "/sitemap.xml",
    "/assets/index-Bv9smjdE.js",
    "/sw.js/missing",
    "/does-not-exist?next=/articles/unread",
    "/articles/9007199254740992",
    "/articles/unread/extra",
    "/feeds/7/unknown",
    "/demo/settings/unknown",
    "/demo/assets/index-Bv9smjdE.js?version=1",
    "/demo/robots.txt",
    "/demo/.well-known/security.txt",
  ])("returns an uncached error instead of the app for %s", async (url) => {
    const response = await app.inject({ url });
    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({ error: "This page does not exist." });
  });

  it("rejects unsupported navigation methods", async () => {
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"] as const) {
      const response = await app.inject({ method, url: "/articles/unread" });
      expect(response.statusCode).toBe(404);
      expect(response.headers["content-type"]).toContain("application/json");
    }
  });
});
