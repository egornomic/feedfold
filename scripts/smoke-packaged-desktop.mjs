import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { run } from "./run-command.mjs";

const development = process.argv.includes("--development");
const executablePath = development
    ? undefined
    : join(
          process.cwd(),
          "release",
          `mac-${process.arch}`,
          "feedfold.app",
          "Contents",
          "MacOS",
          "feedfold",
      );
if (development) {
    await run(process.execPath, ["scripts/prepare-browser.mjs", "--desktop"]);
}

const smokeDirectory = await mkdtemp(
    join(tmpdir(), "feedfold-packaged-smoke-"),
);
const userData = join(smokeDirectory, "feedfold");
await mkdir(userData);
let latestStory = 3;
function publication() {
    return `<!doctype html>
<html>
    <head><title>Rendered reading list</title></head>
    <body>
        <main id="entries"></main>
        <script>
            setTimeout(() => {
                const stories = Array.from({ length: ${latestStory} }, (_, index) => index + 1);
                document.querySelector('#entries').innerHTML = stories
                    .map((number) => String(number).padStart(3, '0'))
                    .map((id) =>
                        '<article><a href="/story-' + id + '"><h2>Story ' + id +
                        '</h2><p>Summary ' + id + '</p></a></article>'
                    )
                    .join('');
            }, 100);
        </script>
    </body>
</html>`;
}
const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(publication());
});

await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
});
const address = server.address();
if (!address || typeof address === "string") {
    throw new Error("The smoke server did not start.");
}

async function withReader(check) {
    const app = await electron.launch({
        executablePath,
        args: development ? ["."] : [],
        env: {
            ...process.env,
            FEEDFOLD_DESKTOP_SMOKE: "1",
            FEEDFOLD_DESKTOP_SMOKE_ALLOW_PRIVATE_NETWORKS: "1",
            FEEDFOLD_DESKTOP_USER_DATA: userData,
        },
        timeout: 20_000,
    });
    try {
        const page = await app.firstWindow({ timeout: 15_000 });
        page.setDefaultTimeout(10_000);
        await page.getByLabel("Primary navigation").waitFor();
        await check(page);
    } finally {
        await app.close();
    }
}

// Use the desktop API for the local web feed. Normal address discovery
// rejects loopback addresses, including in the packaged app.
async function subscribe(page) {
    await page.evaluate(async (url) => {
        async function invoke(operation, payload) {
            const response = await window.feedfoldDesktop.invoke({
                operation,
                payload,
            });
            if (!response.ok) {
                throw new Error(response.error.message);
            }
            return response.value;
        }
        const { candidates } = await invoke("analyzeWebPage", { url });
        if (!candidates.length) {
            throw new Error(
                "The packaged browser did not find the rendered entries.",
            );
        }
        await invoke("createFeed", {
            sourceKind: "web",
            feedUrl: url,
            webConfig: candidates[0].config,
        });
    }, `http://127.0.0.1:${address.port}/`);
}

function story(page, number) {
    return page.getByRole("button", {
        name: `Open Story ${number}`,
        exact: true,
    });
}

try {
    await withReader(async (page) => {
        await page
            .getByRole("heading", { name: "Add your first feed" })
            .waitFor();
        await subscribe(page);
        await story(page, "001").waitFor();

        // Refresh beyond the first page, then use both keys and scrolling.
        latestStory = 125;
        await page.getByRole("button", { name: /^Refresh this view/ }).click();
        await story(page, "125").click();
        await page.getByRole("heading", { name: /^Story 125/ }).waitFor();
        await page.keyboard.press("j");
        await page.getByRole("heading", { name: /^Story 124/ }).waitFor();
        await page.keyboard.press("Escape");
        await story(page, "123").waitFor();

        const list = page.getByLabel("Articles", { exact: true });
        await list.evaluate((element) => {
            element.scrollTop = element.scrollHeight;
        });
        await page
            .getByText("No more articles here", { exact: true })
            .scrollIntoViewIfNeeded();
        await list.press("PageUp");
        await story(page, "006").click();
        await page.getByRole("heading", { name: /^Story 006/ }).waitFor();
        await page.keyboard.press("Escape");
        await page
            .getByRole("button", { name: "Search articles", exact: true })
            .waitFor();

        await page.keyboard.press("ControlOrMeta+f");
        const search = page.getByRole("searchbox", { name: "Search articles" });
        await search.fill("Story 001");
        await search.press("Enter");
        await story(page, "001").click();
        await page
            .getByRole("button", { name: "Save article (S)", exact: true })
            .click();
        await page
            .getByRole("button", { name: "Remove from Saved (S)", exact: true })
            .waitFor();
        console.log("FEEDFOLD_DESKTOP_WEB_FEED_SMOKE_OK");
    });

    await withReader(async (page) => {
        await page.getByRole("button", { name: /^Saved\b/ }).click();
        await story(page, "001").waitFor();
        console.log("FEEDFOLD_DESKTOP_SMOKE_OK");
    });
} finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(smokeDirectory, { recursive: true, force: true });
}
