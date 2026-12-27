import { createRoot } from "react-dom/client";
import { assert, beforeEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { stories } from "../../src/client/features/landing/rain/edition";
import RainEdition from "../../src/client/features/landing/rain/rain-edition";
import "../../src/client/fonts/plex.css";
import "../../src/client/styles/base.css";

const button = (name: string) => page.getByRole("button", { name, exact: true });
const article = page.getByRole("article");

beforeEach(async () => {
  await page.viewport(1024, 760);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  root.render(<RainEdition blocked={false}>{null}</RainEdition>);
  await expect.element(button("Open the reader’s blue newspaper")).toBeVisible();
  return () => {
    root.unmount();
    host.remove();
  };
});

async function catchStory() {
  const rain = document.querySelector("canvas.rain-art");
  const ribbon = document.querySelector(".rain-ribbon");
  if (!(rain instanceof HTMLCanvasElement) || !(ribbon instanceof HTMLElement)) {
    throw new Error("Missing rain");
  }
  // Look for a catchable phrase at the left of the print. Its position depends on
  // the typeface and on the frame where the reader stopped the rain.
  const y = Math.round(rain.clientHeight * 0.27);
  for (let x = 4; x < rain.clientWidth / 4; x += 10) {
    await userEvent.hover(rain, { position: { x, y } });
    if (ribbon.hidden) continue;
    const caught = stories.find((story) => story.feature === ribbon.textContent);
    assert(caught, "The feature on the ribbon should identify a story in the edition");
    await userEvent.click(rain, { position: { x, y } });
    return caught;
  }
  throw new Error("No article could be caught");
}

it.each(["moving", "paused"])(
  "opens the story caught in the %s rain and keeps it first in print",
  async (motion) => {
    if (motion === "paused") await button("Pause motion").click();
    const caught = await catchStory();
    await expect
      .element(article.getByRole("heading"), { timeout: 4000 })
      .toHaveTextContent(caught.feature);
    expect(article.getByRole("link").element().getAttribute("href")).toContain(
      `/${caught.demoPath}`,
    );
    await expect.element(article).toHaveTextContent(caught.text);
    await userEvent.keyboard("jz");
    const print = page.getByRole("dialog", { name: "Your pocket edition" });
    await expect.element(print).toBeVisible();
    const first = print.getByText("02", { exact: true }).element().closest("section");
    expect(first?.textContent).toContain(caught.feature);
    expect(first?.textContent).toContain(caught.text);
    await button("← Back to the rain").click();
    await expect.element(article).toBeVisible();
  },
);

it("keeps the current feature open when a second catch is canceled", async () => {
  await userEvent.keyboard("j");
  await expect.element(article.getByRole("heading")).toHaveTextContent(stories[0].feature);
  await catchStory();
  await userEvent.keyboard("{Escape}");
  await button("Pause motion").click();
  await expect.element(article.getByRole("heading")).toHaveTextContent(stories[0].feature);
  await button("Close paper").click();
  await userEvent.keyboard("j");
  await expect.element(article.getByRole("heading")).toHaveTextContent(stories[1].feature);
});

it("preserves reading progress through the poster and finishes after every story", async () => {
  await button("Pull the cord for the night edition").click();
  await button("Open the reader’s blue newspaper").click();
  await expect.element(article.getByRole("heading")).toHaveTextContent(stories[0].feature);
  await userEvent.keyboard("p");
  await expect.element(button("Show the landing page")).toBeVisible();
  await expect
    .poll(() => document.querySelector("article")?.checkVisibility({ visibilityProperty: true }), {
      timeout: 4000,
    })
    .toBe(false);
  await userEvent.keyboard("{Escape}");
  await expect.element(article.getByRole("heading")).toHaveTextContent(stories[0].feature);
  await button("Close paper").click();
  await userEvent.keyboard("j");
  for (const story of stories.slice(1)) {
    await expect.element(article.getByRole("heading")).toHaveTextContent(story.feature);
    await userEvent.keyboard("j");
  }
  await expect.element(button("Read again")).toBeVisible();
  await button("Read again").click();
  await button("Open the reader’s blue newspaper").click();
  await expect.element(article.getByRole("heading")).toHaveTextContent(stories[0].feature);
});

it("keeps sound and motion choices and the active story when printing on a phone", async () => {
  await page.viewport(390, 844);
  await button("Pause motion").click();
  await button("Listen to the rain").click();
  await button("Show the printer’s notes").click();
  await userEvent.keyboard("jk");
  const current = article.getByRole("heading").element().textContent;
  await button("Fold a pocket edition").click();
  await userEvent.keyboard("jpm");
  await button("← Back to the rain").click();
  await expect.element(button("Mute sound")).toBeVisible();
  await expect.element(button("Resume motion")).toBeVisible();
  expect(article.getByRole("heading").element().textContent).toBe(current);
  await button("Mute sound").click();
  await expect.element(button("Listen to the rain")).toBeVisible();
});
