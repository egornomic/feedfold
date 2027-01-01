import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, type BrowserContextOptions, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, type TestContext } from "vitest";
import { afterTest, currentTest } from "../helpers/resources.js";

type Capture = {
  errors: string[];
  uncaught: string[];
  expected: string[];
  lastFrame?: Buffer;
};
let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 30_000);
afterAll(async () => browser?.close(), 30_000);

const captures = new WeakMap<TestContext, Capture>();

function activeCapture() {
  const test = currentTest();
  const capture = test && captures.get(test);
  if (!capture) throw new Error("Open a browser context inside a test");
  return capture;
}

export function expectPageErrors(...messages: string[]) {
  activeCapture().expected = messages;
}

beforeEach((context) => {
  const { task, onTestFailed, expect } = context;
  const capture: Capture = { errors: [], uncaught: [], expected: [] };
  captures.set(context, capture);
  onTestFailed(async () => {
    const directory = process.env.FEEDFOLD_TEST_ARTIFACTS ?? "test-results/browser";
    await mkdir(directory, { recursive: true });
    const path = join(directory, task.id);
    // The Vitest JSON reporter can replace a timeout message with its stack marker.
    const message = task.result?.errors?.[0]?.message;
    const diagnostics = `${path}.json`;
    const screenshot = capture.lastFrame ? `${path}.jpg` : undefined;
    Object.assign(task.meta, { browser: { message, diagnostics, screenshot } });
    await writeFile(
      diagnostics,
      JSON.stringify(
        {
          file: task.file.name,
          test: task.name,
          message,
          errors: capture.errors,
          uncaught: capture.uncaught,
        },
        null,
        2,
      ),
    );
    if (screenshot && capture.lastFrame) await writeFile(screenshot, capture.lastFrame);
    console.error(`Browser diagnostics saved at ${diagnostics}`);
  });
  return () => {
    captures.delete(context);
    expect(capture.uncaught, "Uncaught browser errors").toEqual(capture.expected);
  };
});

function capturePage(page: Page, capture: Capture) {
  page.on("pageerror", (error) => capture.uncaught.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") capture.errors.push(message.text());
  });
  // Tests close pages in finally blocks before Vitest reports a failure.
  // Keep only the most recent image, without cookies, request bodies or video files.
  void page.screencast
    .start({
      size: { width: 960, height: 720 },
      quality: 60,
      onFrame: ({ data }) => {
        capture.lastFrame = data;
      },
    })
    .catch((error) => {
      if (!page.isClosed()) capture.errors.push(String(error));
    });
}

// Chromium is shared. Cookies, pages and error reports belong to one test.
export async function openBrowserContext(options: BrowserContextOptions) {
  const owner = activeCapture();
  const context = await browser.newContext(options);
  afterTest(() => context.close());
  context.on("page", (page) => capturePage(page, owner));
  // Browser layout errors reach window without a JavaScript exception.
  await context.exposeBinding("reportWindowError", (_, message: string) => {
    owner.uncaught.push(message);
  });
  await context.addInitScript(() => {
    window.addEventListener("error", (event) => {
      if (!event.error && event.message) {
        const report = Reflect.get(window, "reportWindowError");
        void report(event.message);
      }
    });
  });
  return context;
}
