import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { beforeEach, expect } from "vitest";

type Capture = {
  errors: string[];
  uncaught: string[];
  expected: string[];
  lastFrame?: Buffer;
};
let current: Capture | undefined;

export function expectPageErrors(...messages: string[]) {
  if (!current) throw new Error("No active browser test.");
  current.expected = messages;
}

beforeEach(({ task, onTestFailed }) => {
  const capture: Capture = { errors: [], uncaught: [], expected: [] };
  current = capture;
  onTestFailed(async () => {
    const directory = process.env.FEEDFOLD_TEST_ARTIFACTS ?? "test-results/browser";
    await mkdir(directory, { recursive: true });
    const path = join(directory, task.id);
    await writeFile(
      `${path}.json`,
      JSON.stringify(
        {
          file: task.file.name,
          test: task.name,
          errors: capture.errors,
          uncaught: capture.uncaught,
        },
        null,
        2,
      ),
    );
    if (capture.lastFrame) await writeFile(`${path}.jpg`, capture.lastFrame);
    console.error(`Browser diagnostics saved at ${path}.json`);
  });
  return () => {
    current = undefined;
    expect(capture.uncaught, "Uncaught browser errors").toEqual(capture.expected);
  };
});

function capturePage(page: Page) {
  const capture = current;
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
    context.on("page", capturePage);
    // Browser layout errors reach window without a JavaScript exception.
    void context.exposeBinding("reportWindowError", (_, message: string) => {
      current?.uncaught.push(message);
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
