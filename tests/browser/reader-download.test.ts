import { expect, it, onTestFinished } from "vitest";
import { fetchFrom, serve } from "../helpers/publisher.js";
import { addJournal } from "../helpers/reader-backlog.js";
import { startHostedReader } from "./hosted-reader.js";

it("keeps a single download pending and retries only after the reader sees a failure", async () => {
  let requests = 0;
  let offline = true;
  const publisher = await serve((_request, response) => {
    requests++;
    if (offline) {
      response.writeHead(503);
      response.end("Offline");
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(
      "<html><body><main><article><h1>Spring in the garden</h1><p>" +
        "The cherry trees on the south side of the park have blossomed this week. ".repeat(22) +
        "</p></article></main></body></html>",
    );
  });
  const reader = await startHostedReader({ fetchSource: fetchFrom(publisher) });
  onTestFinished(() => reader.close());
  const page = await reader.reader("full-text");
  await addJournal(reader.database, "https://journal.test");
  reader.database.settings.updateSettings(1, { singleKeyShortcuts: true });
  const {
    articles: [article],
  } = await (await page.request.get("/api/articles?state=all&search=spring")).json();
  const articlePath = `/articles/${article.id}`;
  await page.goto(articlePath);
  const feedText = page.getByText("Journal report for spring.", { exact: true });
  await feedText.waitFor();
  const endpoint = `/api${articlePath}/extract`;
  const first = reader.holdResponse(endpoint);
  try {
    await page.getByRole("button", { name: /Load full article/ }).click();
    expect(await first.ready).toBe(200);
    const button = page.getByRole("button", { name: /full article/ }).first();
    expect(await button.isDisabled()).toBe(true);
    const status = async () =>
      (await (await page.request.get(`/api${articlePath}`)).json()).extractionStatus;
    await expect.poll(status).toBe("failed");
    await page.keyboard.press("w");
    await page.keyboard.press("w");
    const response = page.waitForResponse(endpoint);
    first.release();
    await response;
    await page.getByText("Could not load the full article", { exact: true }).waitFor();
    expect(await feedText.isVisible()).toBe(true);
    expect(requests).toBe(1);
    offline = false;
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await page
      .getByText(/The cherry trees/)
      .first()
      .waitFor({ timeout: 8000 });
    expect(await feedText.isVisible()).toBe(false);
    expect(requests).toBe(2);
  } finally {
    first.release();
  }
}, 30_000);
