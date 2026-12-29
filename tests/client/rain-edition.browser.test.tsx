import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { assert, beforeEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Homepage } from "../../src/client/features/landing/homepage";
import { stories } from "../../src/client/features/landing/rain/edition";
import { createDemoData } from "../../src/demo/fixtures";
import { matchAppRoute } from "../../src/shared/app-routes";
import "../../src/client/fonts/plex.css";
import "../../src/client/styles/base.css";

const button = (name: string) => page.getByRole("button", { name, exact: true });
const article = page.getByRole("article");
const heading = article.getByRole("heading");
const demoLink = article.getByRole("link");
const reader = button("Open the reader’s blue newspaper");
const print = page.getByRole("dialog", { name: "Your pocket edition" });

beforeEach(async () => {
  await page.viewport(1024, 760);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  root.render(
    <QueryClientProvider client={new QueryClient()}>
      <Homepage stage="cover" pending={false} onSignIn={() => {}}>
        {null}
      </Homepage>
    </QueryClientProvider>,
  );
  await expect.element(reader).toBeVisible();
  return () => {
    root.unmount();
    host.remove();
    delete document.documentElement.dataset.inputModality;
    history.replaceState(history.state, "", location.pathname + location.search);
  };
});

async function previewStory(exclude?: (typeof stories)[number]) {
  const rain = document.querySelector<HTMLCanvasElement>(".rain-art");
  const ribbon = document.querySelector<HTMLElement>(".rain-ribbon");
  assert(rain && ribbon);
  // Look for a catchable phrase at the left of the print. Its position depends on
  // the typeface and on the frame where the reader stopped the rain.
  for (const fraction of [0.27, 0.4, 0.7]) {
    const y = Math.round(rain.clientHeight * fraction);
    for (let x = 4; x < rain.clientWidth * 0.07; x += 10) {
      await userEvent.hover(rain, { position: { x, y } });
      if (ribbon.hidden) continue;
      const caught = stories.find((story) => story.feature === ribbon.textContent);
      assert(caught, "The feature on the ribbon should identify a story in the edition");
      if (caught === exclude) continue;
      return { rain, ribbon, position: { x, y }, caught };
    }
  }
  assert.fail("A reader should be able to catch a headline in the rain");
}

async function catchStory() {
  const { rain, position, caught } = await previewStory();
  await userEvent.click(rain, { position });
  return caught;
}

function printedPage(number: number) {
  return print.getByText(`0${number}`, { exact: true }).element().closest("section")?.textContent;
}

it("opens the caught story and keeps it first in print", async () => {
  const caught = await catchStory();
  await expect.element(heading, { timeout: 4000 }).toHaveTextContent(caught.feature);
  expect(demoLink.element().getAttribute("href")).toContain(`/${caught.demoPath}`);
  await expect.element(article.getByText(caught.text, { exact: true })).toBeVisible();
  await userEvent.keyboard("jz");
  await expect.element(print).toBeVisible();
  expect(printedPage(2)).toContain(caught.feature);
  expect(printedPage(2)).toContain(caught.text);
});

it("finishes a catch before showing its pocket edition and holds the rain while it is open", async () => {
  const { rain, position, caught } = await previewStory(stories[0]);
  await userEvent.click(rain, { position });
  expect(document.querySelector(".rain-flight")).not.toBeNull();
  await userEvent.keyboard("z");
  await expect.element(print).toBeVisible();
  expect(printedPage(2)).toContain(caught.feature);
  expect(document.querySelector(".rain-flight")).toBeNull();
  const paused = rain.toDataURL();
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    ),
  );
  expect(rain.toDataURL() === paused).toBe(true);
  expect(printedPage(2)).toContain(caught.feature);
  await button("← Back to the rain").click();
  await expect.element(heading).toHaveTextContent(caught.feature);
  await expect.element(button("Pause motion")).toBeVisible();
  await expect.poll(() => rain.toDataURL() !== paused).toBe(true);
});

it("lets a visible cover control cancel a catch and perform its action", async () => {
  const brand = document.querySelector<HTMLElement>(".rain-brand");
  assert(brand);
  const box = brand.getBoundingClientRect();
  await catchStory();
  // Click coordinates so the browser uses the visible target immediately.
  await userEvent.click(document.body, {
    position: { x: box.left + box.width / 2, y: box.top + box.height / 2 },
  });
  await expect.element(button("Show the landing page")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(reader).toBeVisible();
  expect(document.querySelector("article")).toBeNull();
});

it("shows the focused control immediately when Tab interrupts the closing poster", async () => {
  await reader.click();
  await userEvent.keyboard("p");
  await expect
    .poll(() => document.querySelector("article")?.checkVisibility({ visibilityProperty: true }), {
      timeout: 4000,
    })
    .toBe(false);
  await button("Show the landing page").click();
  // The full app records this on keydown. This component test mounts only the landing page.
  document.documentElement.dataset.inputModality = "keyboard";
  await userEvent.tab();
  const close = button("Close paper").element();
  expect(document.activeElement).toBe(close);
  const box = close.getBoundingClientRect();
  const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  expect(target?.closest("button")).toBe(close);
  await userEvent.keyboard("{Enter}");
  await expect.element(reader).toBeVisible();
});

it("stops catches while the sky is blank and restores them when the reader starts over", async () => {
  const { rain, ribbon, position } = await previewStory();
  await userEvent.keyboard("fold");
  await expect.poll(() => ribbon.hidden, { timeout: 4000 }).toBe(true);
  await button("Pause motion").click();
  await userEvent.hover(rain, { position });
  expect(ribbon.hidden).toBe(true);
  await userEvent.click(rain, { position });
  await expect.element(reader).toBeVisible();
  expect(document.querySelector("article")).toBeNull();

  await userEvent.keyboard("j".repeat(stories.length + 1));
  await button("Read again").click();
  const caught = await catchStory();
  await expect.element(heading).toHaveTextContent(caught.feature);
  await expect.element(button("Resume motion")).toBeVisible();
});

it("lets a phone reader finish the edition by tapping the same spot", async () => {
  await page.viewport(390, 844);
  await reader.click();
  const next = button("Next article").element().getBoundingClientRect();
  const x = next.left + next.width / 2;
  const y = next.top + next.height / 2;
  for (const story of stories) {
    expect(heading.element().textContent).toBe(story.feature);
    await userEvent.click(document.body, { position: { x, y } });
  }
  await expect.element(button("Read again")).toBeVisible();
});

it("keeps the current feature open when a second catch is canceled", async () => {
  await userEvent.keyboard("jk");
  expect(heading.element().textContent).toBe(stories.at(-1)?.feature);
  await userEvent.keyboard("j");
  await catchStory();
  await userEvent.keyboard("{Escape}");
  await button("Pause motion").click();
  await expect.element(heading).toHaveTextContent(stories[0].feature);
  await button("Close paper").click();
  await userEvent.keyboard("j");
  await expect.element(heading).toHaveTextContent(stories[1].feature);
});

it("fills the six printed pages in discovery order and keeps them after the last story closes", async () => {
  async function checkPrint(...order: number[]) {
    await userEvent.keyboard("z");
    await expect.element(print).toBeVisible();
    for (const [i, story] of order.entries()) {
      expect(printedPage(i + 2)).toContain(stories[story]?.feature);
    }
    await button("← Back to the rain").click();
  }
  // Revisit the first story, then read the whole edition backwards.
  await userEvent.keyboard("jkj");
  await checkPrint(0, 11, 1, 2, 3, 4);
  await userEvent.keyboard("k".repeat(stories.length - 1));
  await expect.element(button("Finish this edition")).toBeVisible();
  await button("Close paper").click();
  await expect.element(button("Read again")).toBeVisible();
  await checkPrint(0, 11, 10, 9, 8, 7);
});

it("returns from the poster, links each story to its demo and finishes the edition", async () => {
  const { articles } = createDemoData();
  await button("Pull the cord for the night edition").click();
  await reader.click();
  await expect.element(heading).toHaveTextContent(stories[0].feature);
  await userEvent.keyboard("p");
  await expect.element(button("Show the landing page")).toBeVisible();
  await expect
    .poll(() => document.querySelector("article")?.checkVisibility({ visibilityProperty: true }), {
      timeout: 4000,
    })
    .toBe(false);
  await userEvent.keyboard("{Escape}");
  for (const story of stories) {
    await expect.element(heading).toHaveTextContent(story.feature);
    expect(demoLink.element().getAttribute("href")).toContain(`/${story.demoPath}`);
    const url = new URL(story.demoPath, "https://feedfold.com/demo/");
    const route = matchAppRoute(url.pathname, url.search, "/demo/");
    expect(route).not.toBeNull();
    if (route?.kind === "article") {
      expect(articles.some((item) => item.id === route.articleId)).toBe(true);
    }
    await userEvent.keyboard("j");
  }
  await expect.element(button("Read again")).toBeVisible();
  await button("Read again").click();
  await reader.click();
  await expect.element(heading).toHaveTextContent(stories[0].feature);
});

it("keeps sound and motion choices and the active story when printing on a phone", async () => {
  await page.viewport(390, 844);
  await button("Pause motion").click();
  await button("Listen to the rain").click();
  await button("Show the printer’s notes").click();
  const caught = await catchStory();
  await expect.element(heading).toHaveTextContent(caught.feature);
  await button("Fold a pocket edition").click();
  await userEvent.keyboard("jpm");
  await button("← Back to the rain").click();
  await expect.element(button("Mute sound")).toBeVisible();
  await expect.element(button("Resume motion")).toBeVisible();
  await expect.element(heading).toHaveTextContent(caught.feature);
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(button("Show the printer’s notes").element());
  await button("Mute sound").click();
  await expect.element(button("Listen to the rain")).toBeVisible();
});
