import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { beforeEach, expect, type TestContext } from "vitest";
import { currentTest } from "../helpers/resources.js";

type Capture = {
  errors: string[];
  uncaught: string[];
  expected: string[];
  lastFrame?: Buffer;
};
const captures = new Map<TestContext, Capture>();

function activeCapture() {
  const test = currentTest();
  if (test) return captures.get(test);
  // A browser context opened in beforeAll can serve several tests in sequence.
  return captures.size === 1 ? captures.values().next().value : undefined;
}

export function expectPageErrors(...messages: string[]) {
  const current = activeCapture();
  if (!current) throw new Error("No active browser test.");
  current.expected = messages;
}

beforeEach((context) => {
  const { task, onTestFailed } = context;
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

function capturePage(page: Page, capture: Capture | undefined) {
  if (!capture) return;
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

export async function launchBrowser() {
  const browser = await chromium.launch({ headless: true });
  browser.on("context", (context) => {
    // Playwright reports pages on the browser connection, which can be
    // older than the test that opened this context.
    const owner = activeCapture();
    context.on("page", (page) => capturePage(page, owner ?? activeCapture()));
    // Browser layout errors reach window without a JavaScript exception.
    void context.exposeBinding("reportWindowError", (_, message: string) => {
      (owner ?? activeCapture())?.uncaught.push(message);
    });
    void context.addInitScript(() => {
      window.addEventListener("error", (event) => {
        if (!event.error && event.message) {
          const report = Reflect.get(window, "reportWindowError");
          void report(event.message);
        }
      });
    });
  });
  return browser;
}
