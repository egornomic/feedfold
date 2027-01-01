import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { chromium } from "playwright-core";

// Run inside the disposable image with its own empty database.
const baseURL = `http://127.0.0.1:${process.env.PORT}`;
const browser = await chromium.launch();
const page = await browser.newPage({ baseURL });
try {
    page.setDefaultTimeout(10_000);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const reader = page.locator(".reader-toolbar");
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
        const url = new URL(response.url());
        if (
            url.origin === baseURL &&
            response.status() >= 400 &&
            ["script", "stylesheet"].includes(response.request().resourceType())
        ) {
            const failure = `${response.status()} ${url.pathname}`;
            console.error(failure);
            errors.push(failure);
        }
    });

    await page.goto("/");
    assert.equal(await page.title(), "feedfold");
    await button("Sign in").click();
    await button("Create account").click();
    await page.getByRole("textbox", { name: "Username" }).fill("image-reader");
    await page.locator("#auth-password").fill(randomUUID());
    await button("Create account").click();
    await button("Skip for now").click();
    await reader.waitFor();
    await page.reload();
    await reader.waitFor();
    const session = await page.request.get("/api/auth/session");
    assert.equal(session.status(), 200);
    assert.equal((await session.json()).user.username, "image-reader");

    const backendRequests = [];
    page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.origin === baseURL && url.pathname.startsWith("/api/")) {
            backendRequests.push(url.pathname);
        }
    });
    await page.goto("/demo/");
    await reader.waitFor();
    await page.locator(".article-open-button").first().click();
    await button("Back to articles").waitFor();
    assert.deepEqual(
        backendRequests,
        [],
        "The public demo must work without the reader API",
    );
    assert.deepEqual(errors, []);
    console.log("Account creation, session reload and demo article passed.");
} catch (error) {
    const output = process.env.FEEDFOLD_TEST_ARTIFACTS;
    if (output && !page.isClosed()) {
        await page.screenshot({ path: join(output, "smoke.png") });
    }
    throw error;
} finally {
    await browser.close();
}
