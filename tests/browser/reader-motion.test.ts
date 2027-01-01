import type { CDPSession } from "playwright-core";
import { describe, it } from "vitest";
import { openBrowserContext } from "./diagnostics.js";
import { getReader } from "./reader-browser-fixture.js";

async function openTouchReader(
  index = 3,
  reducedMotion: "reduce" | "no-preference" = "no-preference",
  cpuSlowdown = 1,
  frames: "realtime" | "manual" = "realtime",
) {
  const { backlog, context, expect, origin } = getReader();
  const touchContext = await openBrowserContext({
    baseURL: origin,
    storageState: await context.storageState(),
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    reducedMotion,
  });
  const page = await touchContext.newPage();
  if (frames === "manual") await page.clock.install();
  page.setDefaultTimeout(5000);
  await page.goto(`${origin}feeds/${backlog.feed.id}/all`);
  await page.getByRole("button", { name: "Reader options", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Magazine", exact: true }).click();
  await page.locator(".article-open-button").nth(index).click();
  await page.locator(".article-swipe-layer.is-active .article-content").waitFor();
  if (frames === "manual") await page.clock.pauseAt(new Date(Date.now() + 1000));
  const session = await touchContext.newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate: cpuSlowdown });
  const touch = async (
    type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
    x = 0,
    y = 450,
    timestamp?: number,
  ) => {
    await session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y, id: 1 }],
      ...(timestamp === undefined ? {} : { timestamp }),
    });
    // Sample three frames into entry, even if the test runner pauses between commands.
    if (frames === "manual" && type === "touchEnd") await page.clock.runFor(48);
  };
  return {
    page,
    touchContext,
    session,
    touch,
    expectAdjacentArticles: async () => {
      const pages = await page.locator(".article-swipe-layer").evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          return { left: rect.left, right: rect.right };
        }),
      );
      const [left, right] = pages.sort((a, b) => a.left - b.left);
      if (!left || !right) throw new Error("A visible article disappeared during entry");
      expect(Math.abs(left.right - right.left)).toBeLessThan(1);
    },
    swipe: async (from: number, to: number, cancelled = false) => {
      await touch("touchStart", from);
      for (let step = 1; step <= 6; step++) {
        await touch("touchMove", from + ((to - from) * step) / 6);
        if (frames === "manual") await page.clock.runFor(16);
        else await page.waitForTimeout(16);
      }
      await touch(cancelled ? "touchCancel" : "touchEnd");
    },
    title: () => page.locator(".article-swipe-layer.is-active .article-header h2").textContent(),
    settled: async () => {
      if (frames === "manual") await page.clock.runFor(1000);
      await expect.poll(() => page.locator(".article-swipe-layer").count()).toBe(1);
      await expect
        .poll(() =>
          page
            .locator(".article-swipe-layer.is-active")
            .evaluate((element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).m41),
        )
        .toBe(0);
    },
  };
}

async function nativeVideoControlBox(session: CDPSession, pseudo: string) {
  const { root } = await session.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await session.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: ".article-swipe-layer.is-active video",
  });
  const { node } = await session.send("DOM.describeNode", { nodeId, depth: -1, pierce: true });
  function findControl(candidate: typeof node): typeof node | undefined {
    if (candidate.attributes?.includes(pseudo)) return candidate;
    for (const child of [...(candidate.children ?? []), ...(candidate.shadowRoots ?? [])]) {
      const control = findControl(child);
      if (control) return control;
    }
    return undefined;
  }
  const control = findControl(node);
  if (!control) throw new Error(`Expected native video control: ${pseudo}`);
  const { model } = await session.send("DOM.getBoxModel", { backendNodeId: control.backendNodeId });
  const [left, top, right, , , bottom] = model.content;
  if (left === undefined || top === undefined || right === undefined || bottom === undefined)
    throw new Error("Expected native control coordinates");
  return { left, right, x: (left + right) / 2, y: (top + bottom) / 2 };
}

describe("reader motion with touch input and the live API", () => {
  it("previews a pull at the top and loads full text only on a deliberate release", async () => {
    const { database, expect } = getReader();
    const articleId = 4;
    const { page, touchContext, touch } = await openTouchReader(articleId - 1);
    try {
      const layer = page.locator(".article-swipe-layer.is-active");
      const top = () => layer.evaluate((element) => element.getBoundingClientRect().top);
      const resting = await top();
      const endpoint = `/api/articles/${articleId}/extract`;
      let requests = 0;
      page.on("request", (request) => {
        if (request.url().endsWith(endpoint)) requests++;
      });
      await touch("touchStart", 180, 350);
      await touch("touchMove", 180, 430);
      await expect.poll(top).toBeGreaterThan(resting + 64);
      await touch("touchMove", 180, 380);
      await expect.poll(top).toBeLessThan(resting + 64);
      await touch("touchEnd");
      await expect.poll(top).toBe(resting);
      expect(await layer.evaluate((element) => element.scrollTop)).toBe(0);
      expect(requests).toBe(0);

      // The server has the full article, but the open reader still has only the feed text.
      database.connection
        .prepare(
          "UPDATE articles SET content_html = ?, extraction_status = 'complete' WHERE id = ?",
        )
        .run("<p>Full article from the source.</p>", articleId);
      await touch("touchStart", 180, 350);
      await touch("touchMove", 180, 430);
      await expect.poll(top).toBeGreaterThan(resting + 64);
      expect(requests).toBe(0);
      await touch("touchEnd");
      await layer.getByText("Full article from the source.").waitFor();
      await expect.poll(top).toBe(resting);
      expect(requests).toBe(1);
    } finally {
      await touchContext.close();
    }
  });

  it("scrolls wide equations without navigating away from the article", async () => {
    const { database, expect } = getReader();
    const articleId = 5;
    const originalHtml = database.articles.getArticle(1, articleId)?.feedContentHtml;
    database.connection
      .prepare("UPDATE articles SET feed_content_html = ? WHERE id = ?")
      .run(
        String.raw`<p>\[\sum_{i=1}^{n} x_i = x_1 + x_2 + x_3 + x_4 + x_5 + x_6 + x_7 + x_8 + x_9 + x_{10}\]</p>`,
        articleId,
      );
    const { page, touchContext, touch, title, settled } = await openTouchReader(articleId - 1);
    try {
      const originalTitle = await title();
      const equation = page.locator(".article-swipe-layer.is-active .katex-display");
      const box = await equation.boundingBox();
      if (!box) throw new Error("The equation is missing");
      const x = box.x + box.width - 10;
      const y = box.y + box.height / 2;
      await touch("touchStart", x, y);
      for (let step = 1; step <= 6; step++) {
        await touch("touchMove", x - step * 30, y);
        await page.waitForTimeout(16);
      }
      await touch("touchEnd");
      await settled();
      expect(await title()).toBe(originalTitle);
      await expect
        .poll(() => equation.evaluate((element) => element.scrollLeft))
        .toBeGreaterThan(0);
    } finally {
      await touchContext.close();
      database.connection
        .prepare("UPDATE articles SET feed_content_html = ? WHERE id = ?")
        .run(originalHtml, articleId);
    }
  });

  it.each([1, 6])(
    "restores cancelled and boundary swipes, then navigates and reverses without losing a visible page (%ix CPU slowdown)",
    async (cpuSlowdown) => {
      const { expect } = getReader();
      const { page, expectAdjacentArticles, touchContext, touch, swipe, title, settled } =
        await openTouchReader(0, "no-preference", cpuSlowdown, "manual");
      try {
        const original = await title();
        await swipe(320, 130, true);
        await settled();
        expect(await title()).toBe(original);
        await swipe(100, 280);
        await settled();
        expect(await title()).toBe(original);
        await swipe(320, 130);
        await expect.poll(title).toContain("0001");
        await touch("touchStart", 110);
        // A finger resting on an entering page must not discard its visible neighbour.
        await expectAdjacentArticles();
        for (const x of [140, 170, 200, 230, 260]) {
          await touch("touchMove", x);
          await page.clock.runFor(16);
        }
        await touch("touchEnd");
        await expect.poll(title).toBe(original);
        await settled();
      } finally {
        await touchContext.close();
      }
    },
  );

  it("uses the prepared player and stops playback before a swipe settles", async () => {
    const { expect } = getReader();
    const { page, touchContext, swipe, title, settled } = await openTouchReader(
      0,
      "no-preference",
      1,
      "manual",
    );
    try {
      const video = await page.locator(".article-swipe-layer.is-active video").elementHandle();
      const player = await (
        await page.locator(".article-preload iframe").elementHandle()
      )?.contentFrame();
      if (!video || !player) throw new Error("Missing article videos");
      await video.evaluate(async (element: HTMLVideoElement) => {
        element.muted = true;
        await element.play();
      });
      await swipe(320, 130);
      await expect.poll(title).toContain("0001");
      expect(await page.locator(".article-swipe-layer").count()).toBe(2);
      expect.soft(await video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
      const active = page.locator(".article-swipe-layer.is-active iframe");
      expect(await (await active.elementHandle())?.contentFrame()).toBe(player);
      await player.locator("video").evaluate((element: HTMLVideoElement) => element.play());
      await swipe(100, 280);
      await expect.poll(title).toContain("0000");
      expect(await page.locator(".article-swipe-layer").count()).toBe(2);
      expect(player.isDetached()).toBe(true);
      await settled();
      await page.locator(".article-preload iframe").waitFor({ state: "attached" });
    } finally {
      await touchContext.close();
    }
  });

  it("keeps the previous article beside the current one after reversing a swipe", async () => {
    const { expect } = getReader();
    const { expectAdjacentArticles, touchContext, touch, swipe, title, settled } =
      await openTouchReader(3, "no-preference", 1, "manual");
    try {
      await swipe(320, 150);
      await expect.poll(title).toContain("0004");
      await swipe(100, 270);
      await expect.poll(title).toContain("0003");
      await settled();

      await swipe(100, 270);
      await expect.poll(title).toContain("0002");
      await touch("touchStart", 200);
      await expectAdjacentArticles();
      await touch("touchEnd");
      await settled();
    } finally {
      await touchContext.close();
    }
  });

  it("accepts another swipe after K cancels a turn to a slow article", async () => {
    const { expect } = getReader();
    const { page, touchContext, swipe, title, settled } = await openTouchReader(
      3,
      "no-preference",
      1,
      "manual",
    );
    const held = Promise.withResolvers<void>();
    try {
      await page.route("**/api/articles/7", async (route) => {
        await held.promise;
        await route.continue();
      });
      for (const index of [4, 5]) {
        await page.keyboard.press("j");
        await expect.poll(title).toContain(`000${index}`);
      }
      await swipe(320, 130);
      await page.waitForURL("**/articles/7");
      expect(await title()).toContain("0005");
      await page.keyboard.press("k");
      await page.waitForURL("**/articles/6");
      held.resolve();
      await settled();
      await swipe(100, 280);
      await expect.poll(title).toContain("0004");
    } finally {
      held.resolve();
      await touchContext.close();
    }
  });

  it("accepts repeated navigation and a keyboard interruption, with actions applying to the visible article", async () => {
    const { database, expect } = getReader();
    const { page, touchContext, swipe, title, settled } = await openTouchReader();
    try {
      await swipe(320, 140);
      await expect.poll(title).toContain("0004");
      await swipe(320, 140);
      await expect.poll(title).toContain("0005");
      await page.keyboard.press("j");
      await expect.poll(title).toContain("0006");
      await settled();
      await page.keyboard.press("s");
      await expect.poll(() => database.articles.getArticle(1, 7)?.isSaved).toBe(true);
      await page.keyboard.press("k");
      await expect.poll(title).toContain("0005");
    } finally {
      await touchContext.close();
    }
  });

  it("keeps reduced-motion swipes stationary and preserves vertical scrolling and selected text", async () => {
    const { expect } = getReader();
    const { page, touchContext, touch, swipe, title, settled } = await openTouchReader(8, "reduce");
    try {
      const original = await title();
      await touch("touchStart", 200, 680);
      for (const y of [630, 580, 530, 480, 430, 380]) {
        await touch("touchMove", 200, y);
        await page.waitForTimeout(16);
      }
      await touch("touchEnd");
      await expect
        .poll(() =>
          page.locator(".article-swipe-layer.is-active").evaluate((element) => element.scrollTop),
        )
        .toBeGreaterThan(0);
      expect(await title()).toBe(original);
      await touch("touchStart", 320);
      await touch("touchMove", 230);
      await page.waitForTimeout(32);
      expect(
        await page
          .locator(".article-swipe-layer.is-active")
          .evaluate((element) => getComputedStyle(element).transform),
      ).toBe("none");
      await touch("touchCancel");
      await settled();
      const selected = await page
        .locator(".article-swipe-layer.is-active .article-content p")
        .first()
        .evaluate((element) => {
          const selection = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(element);
          selection?.removeAllRanges();
          selection?.addRange(range);
          return selection?.toString();
        });
      expect(selected?.length).toBeGreaterThan(0);
      await swipe(320, 120);
      expect(await title()).toBe(original);
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      await swipe(320, 120);
      await expect.poll(title).toContain("0009");
      await settled();
    } finally {
      await touchContext.close();
    }
  });

  it("closes dialogs during entry and restores usable keyboard controls on each reopening", async () => {
    const { expect, open } = getReader();
    const page = await open("magazine");
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        await page
          .getByRole("button", { name: "Open keyboard shortcut reference (?)", exact: true })
          .click();
        await page.getByRole("button", { name: "Close shortcuts", exact: true }).waitFor();
        await page
          .getByRole("button", { name: "Close shortcuts", exact: true })
          .click({ force: true });
        await page.locator(".shortcut-dialog").waitFor({ state: "detached" });
      }
      await page.keyboard.press("?");
      await page.getByRole("heading", { name: "Keyboard shortcuts", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".shortcut-dialog").waitFor({ state: "detached" });
      await page.keyboard.press("j");
      await expect
        .poll(() => page.locator(".article-swipe-layer.is-active h2").textContent())
        .toContain("0000");
      expect(await page.locator(".dialog-backdrop").count()).toBe(0);
    } finally {
      await page.close();
    }
  });
});

it("swipes across a native article video while preserving playback and vertical scrolling", async () => {
  const { expect } = getReader();
  const { page, touchContext, session, touch, title, settled } = await openTouchReader(0);
  try {
    const video = page.locator(".article-swipe-layer.is-active video");
    const bounds = async () => {
      await video.scrollIntoViewIfNeeded();
      const box = await video.boundingBox();
      if (!box) throw new Error("Expected a visible article video");
      return box;
    };
    const swipeVideo = async (cancelled = false) => {
      const box = await bounds();
      const y = box.y + box.height / 3;
      await touch("touchStart", box.x + box.width * 0.8, y);
      for (let step = 1; step <= 6; step++) {
        await touch("touchMove", box.x + box.width * (0.8 - step * 0.1), y);
        await page.waitForTimeout(16);
      }
      await touch(cancelled ? "touchCancel" : "touchEnd");
    };
    await swipeVideo();
    await expect.poll(title).toContain("0001");
    await settled();
    await page.keyboard.press("k");
    await expect.poll(title).toContain("0000");
    await settled();

    await swipeVideo(true);
    await settled();
    expect(await title()).toContain("0000");
    expect(await video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);

    await bounds();
    const play = await nativeVideoControlBox(session, "-webkit-media-controls-play-button");
    await page.touchscreen.tap(play.x, play.y);
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(0);
    await swipeVideo();
    await expect.poll(title).toContain("0001");
    await settled();
    await page.keyboard.press("k");
    await expect.poll(title).toContain("0000");
    await settled();

    const scrollBox = await bounds();
    const layer = page.locator(".article-swipe-layer.is-active");
    const scrollTop = await layer.evaluate((element) => element.scrollTop);
    const x = scrollBox.x + scrollBox.width / 2;
    const y = scrollBox.y + scrollBox.height / 3;
    await touch("touchStart", x, y);
    for (let step = 1; step <= 6; step++) {
      await touch("touchMove", x, y - step * 15);
      await page.waitForTimeout(16);
    }
    await touch("touchEnd");
    await expect
      .poll(() => layer.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(scrollTop);
    expect(await title()).toContain("0000");
  } finally {
    await touchContext.close();
  }
});

it("seeks with native video controls without changing articles", async () => {
  const { expect } = getReader();
  const { page, touchContext, session, touch, title, settled } = await openTouchReader(0);
  try {
    const video = page.locator(".article-swipe-layer.is-active video");
    await video.scrollIntoViewIfNeeded();
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState))
      .toBeGreaterThanOrEqual(2);
    await video.tap();
    const { left, right, y } = await nativeVideoControlBox(
      session,
      "-webkit-media-controls-timeline",
    );
    const originalTitle = await title();
    for (const [from, to] of [
      [0.2, 0.8],
      [0.8, 0.2],
    ] as const) {
      await touch("touchStart", left + (right - left) * from, y);
      for (let step = 1; step <= 6; step++) {
        await touch("touchMove", left + (right - left) * (from + ((to - from) * step) / 6), y);
        await page.waitForTimeout(16);
      }
      await touch("touchEnd");
      await expect
        .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
        .toBeGreaterThan(to === 0.8 ? 15 : 0);
      if (to === 0.2)
        expect(
          await video.evaluate((element: HTMLVideoElement) => element.currentTime),
        ).toBeLessThan(15);
      await settled();
      expect(await title()).toBe(originalTitle);
    }
  } finally {
    await touchContext.close();
  }
});

it("keeps retargeted video-control drags on the current article", async () => {
  const { expect } = getReader();
  const { page, touchContext, title, settled } = await openTouchReader(0);
  try {
    const video = page.locator(".article-swipe-layer.is-active video");
    await video.scrollIntoViewIfNeeded();
    const box = await video.boundingBox();
    if (!box) throw new Error("Expected a visible article video");
    const originalTitle = await title();
    // WebKit exposes touches on native controls as touches on the video itself.
    for (const y of [box.y + 32, box.y + box.height - 32]) {
      const pointer = {
        pointerId: 7,
        pointerType: "touch",
        isPrimary: true,
        button: 0,
        clientY: y,
      };
      await video.dispatchEvent("pointerdown", {
        ...pointer,
        buttons: 1,
        clientX: box.x + box.width * 0.8,
      });
      for (let step = 1; step <= 6; step++) {
        await video.dispatchEvent("pointermove", {
          ...pointer,
          buttons: 1,
          clientX: box.x + box.width * (0.8 - step * 0.1),
        });
        await page.waitForTimeout(16);
      }
      await video.dispatchEvent("pointerup", {
        ...pointer,
        buttons: 0,
        clientX: box.x + box.width * 0.2,
      });
      await settled();
      expect(await title()).toBe(originalTitle);
    }
  } finally {
    await touchContext.close();
  }
});

it("swipes across an article image without opening it and still opens the image on a tap", async () => {
  const { expect } = getReader();
  const { page, touchContext, touch, title, settled } = await openTouchReader(0);
  try {
    const image = page.getByRole("button", { name: "Enlarge image: Delayed landscape" });
    await image.scrollIntoViewIfNeeded();
    const bounds = await image.boundingBox();
    if (!bounds) throw new Error("Expected a visible article image");
    const y = Math.min(700, bounds.y + bounds.height / 2);
    await touch("touchStart", 300, y);
    for (const x of [270, 240, 210, 180, 150]) {
      await touch("touchMove", x, y);
      await page.waitForTimeout(16);
    }
    await touch("touchEnd");
    await expect.poll(title).toContain("0001");
    await settled();
    const viewer = page.getByRole("dialog", { name: "Image preview" });
    expect(await viewer.isVisible()).toBe(false);
    await page.keyboard.press("k");
    await expect.poll(title).toContain("0000");
    await image.tap();
    await viewer.getByRole("img", { name: "Delayed landscape" }).tap();
    await viewer.waitFor({ state: "hidden" });
  } finally {
    await touchContext.close();
  }
});

it("keeps the same part of a photo under the fingers when panning at maximum zoom", async () => {
  const { expect } = getReader();
  const { page, touchContext, session } = await openTouchReader(0, "reduce");
  try {
    await page.getByRole("button", { name: "Enlarge image: Delayed landscape" }).tap();
    const viewer = page.getByRole("dialog", { name: "Image preview" });
    const image = viewer.getByRole("img");
    const bounds = () =>
      image.evaluate((img) => {
        const { x, y, width } = img.getBoundingClientRect();
        return { x, y, width };
      });
    await image.evaluate((img: HTMLImageElement) => img.decode());
    const fit = await bounds();
    const pinch = (type: "touchStart" | "touchMove", distance: number, x = 195, y = 422) =>
      session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: [
          { x: x - distance / 2, y, id: 1 },
          { x: x + distance / 2, y, id: 2 },
        ],
      });
    await pinch("touchStart", 50);
    await pinch("touchMove", 100);
    await expect.poll(async () => (await bounds()).width).toBeCloseTo(fit.width * 2, 0);
    await pinch("touchMove", 230);
    await expect.poll(async () => (await bounds()).width).toBeCloseTo(fit.width * 4, 0);
    const before = await bounds();
    await pinch("touchMove", 260, 165, 402);
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    const after = await bounds();
    expect(after.width).toBeCloseTo(before.width, 0);
    expect(after.x).toBeCloseTo(before.x - 30, 0);
    expect(after.y).toBeCloseTo(before.y - 20, 0);
    await image.tap();
    await viewer.waitFor({ state: "hidden" });
  } finally {
    await touchContext.close();
  }
});

it("interrupts a summary entrance with keyboard toggles without stale text or shifted reading content", async () => {
  const { database, expect } = getReader();
  const id = 4;
  const { revision } = database.connection
    .prepare("SELECT content_revision AS revision FROM articles WHERE id = ?")
    .get(id) as { revision: number };
  database.ai.saveArticleAiSummary(1, id, revision, {
    promptVersion: 1,
    promptId: null,
    sourceKind: "feed",
    provider: "openai",
    model: "saved-summary",
    text: "A cached summary for repeated opening.",
    usage: { inputTokens: 20, outputTokens: 20 },
  });
  const { page, touchContext } = await openTouchReader(3);
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.getByRole("button", { name: "Choose an AI action", exact: true }).click();
      await page.getByRole("menuitem", { name: "Summarize", exact: true }).click();
      await page.getByText("A cached summary for repeated opening.", { exact: true }).waitFor();
      await page.keyboard.press("m");
      await page.locator(".article-ai-summary").waitFor({ state: "detached" });
      await page.keyboard.press("m");
      await page.getByText("A cached summary for repeated opening.", { exact: true }).waitFor();
      await page.keyboard.press("m");
      await page.locator(".article-ai-summary").waitFor({ state: "detached" });
    }
    expect(
      await page.locator(".article-reading-flow").evaluate(async (element) => {
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        return getComputedStyle(element).transform;
      }),
    ).toBe("none");
    expect(await page.locator(".summary-action").getAttribute("aria-pressed")).toBe("false");
  } finally {
    await touchContext.close();
  }
});

it("closes the phone navigation drawer when it is dragged back toward its edge", async () => {
  const { expect } = getReader();
  const { page, touchContext, touch } = await openTouchReader();
  const drawerX = () =>
    page
      .locator(".sidebar")
      .evaluate((element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).m41);
  const drag = async (from: number, to: number, steps: number, y = 300, interval = 16) => {
    await touch("touchStart", from, y);
    for (let step = 1; step <= steps; step++) {
      await touch("touchMove", from + ((to - from) * step) / steps, y);
      await page.waitForTimeout(interval);
    }
  };
  try {
    await page.getByRole("button", { name: "Back to articles", exact: true }).click();
    await page.locator(".reader-toolbar").getByRole("button", { name: "Open navigation" }).click();
    await expect.poll(drawerX).toBe(0);

    // The drawer and scrim follow the finger, and a short slow drag springs back open.
    await drag(220, 140, 8);
    expect(await drawerX()).toBeCloseTo(-80, 0);
    expect(
      Number(await page.locator(".nav-scrim").evaluate((e) => getComputedStyle(e).opacity)),
    ).toBeLessThan(1);
    await page.waitForTimeout(300);
    await touch("touchEnd");
    await expect.poll(drawerX).toBe(0);
    expect(await page.locator(".nav-scrim.is-open").count()).toBe(1);

    // A vertical drag is left to scrolling, and holding a feed picks it up instead of moving the drawer.
    await touch("touchStart", 220, 500);
    for (let step = 1; step <= 8; step++) {
      await touch("touchMove", 220 - step * 2, 500 - step * 25);
      await page.waitForTimeout(16);
    }
    await touch("touchEnd");
    expect(await drawerX()).toBe(0);
    await touch("touchStart", 220, 300);
    await page.waitForTimeout(400);
    for (let step = 1; step <= 8; step++) {
      await touch("touchMove", 220 - step * 15, 300);
      await page.waitForTimeout(16);
    }
    expect(await page.locator(".sidebar.is-dragging-feed").count()).toBe(1);
    expect(await drawerX()).toBe(0);
    await touch("touchEnd");
    await expect.poll(drawerX).toBe(0);
    expect(await page.locator(".nav-scrim.is-open").count()).toBe(1);

    // A long drag closes it.
    await drag(240, 60, 8);
    await touch("touchEnd");
    await expect.poll(() => page.locator(".nav-scrim.is-open").count()).toBe(0);
    await expect.poll(drawerX).toBeLessThan(-290);

    // A quick short flick closes it even when the browser delivers movement slowly.
    await page.locator(".reader-toolbar").getByRole("button", { name: "Open navigation" }).click();
    await expect.poll(drawerX).toBe(0);
    const flickStart = Date.now() / 1000;
    await touch("touchStart", 220, 300, flickStart);
    for (let step = 1; step <= 4; step++) {
      await page.waitForTimeout(45);
      await touch("touchMove", 220 - step * 15, 300, flickStart + step * 0.015);
    }
    await touch("touchEnd", 0, 0, flickStart + 0.065);
    await expect.poll(() => page.locator(".nav-scrim.is-open").count()).toBe(0);

    // A short slow swipe on a navigation link keeps the drawer and current page open.
    await page.locator(".reader-toolbar").getByRole("button", { name: "Open navigation" }).click();
    await expect.poll(drawerX).toBe(0);
    const saved = await page
      .locator(".sidebar")
      .getByRole("button", { name: /Saved/ })
      .boundingBox();
    if (!saved) throw new Error("Saved link is not visible");
    const path = new URL(page.url()).pathname;
    await drag(saved.x + 150, saved.x + 110, 4, saved.y + saved.height / 2, 35);
    await touch("touchEnd");
    await expect.poll(drawerX).toBe(0);
    await page.waitForTimeout(300);
    expect(new URL(page.url()).pathname).toBe(path);
    expect(await page.locator(".nav-scrim.is-open").count()).toBe(1);
    await page.touchscreen.tap(370, 600);
    await expect.poll(() => page.locator(".nav-scrim.is-open").count()).toBe(0);

    // Tapping beside the drawer still closes it.
    await page.locator(".reader-toolbar").getByRole("button", { name: "Open navigation" }).click();
    await expect.poll(drawerX).toBe(0);
    await page.touchscreen.tap(370, 600);
    await expect.poll(() => page.locator(".nav-scrim.is-open").count()).toBe(0);
  } finally {
    await touchContext.close();
  }
});
