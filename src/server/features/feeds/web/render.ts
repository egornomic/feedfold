import type { Page, Response } from "playwright-core";
import type {
    WebFeedConfig,
    WebFeedSelectors,
} from "../../../../shared/api/web-feeds.js";
import { singleLine } from "../../../content/text.js";
import { FeedReadError } from "../error.js";
import { capturePage, checkDocumentSize } from "./capture.js";
import { EXCLUDED_REGION_SELECTOR, REPEATED_ITEM_TAGS } from "./items.js";

export interface RenderTiming {
    timeoutMs: number;
    settleQuietMs: number;
    settleTimeoutMs: number;
}

function checkResponse(response: Response | null) {
    if (!response) {
        throw new FeedReadError(
            "Could not load this page. Check the address, then try again.",
            "network",
        );
    }
    const status = response.status();
    if (status === 401 || status === 407) {
        throw new FeedReadError(
            "This page is not public. Use a page that does not require sign-in.",
            "inaccessible",
            status,
        );
    }
    if (status === 403 || status === 429) {
        throw new FeedReadError(
            "This page blocked automated loading. Choose another page, or try again later.",
            "access_blocked",
            status,
        );
    }
    if (status >= 400) {
        throw new FeedReadError(
            `This page returned HTTP ${status}. Try again later.`,
            "http",
            status,
        );
    }
    const headers = response.headers();
    const contentType = headers["content-type"]
        ?.split(";", 1)[0]
        ?.trim()
        .toLowerCase();
    if (
        contentType &&
        contentType !== "text/html" &&
        contentType !== "application/xhtml+xml"
    ) {
        throw new FeedReadError(
            "This URL does not return an HTML page. Choose a website page instead.",
            "unsupported_content",
            status,
        );
    }
    if (/attachment/i.test(headers["content-disposition"] ?? "")) {
        throw new FeedReadError(
            "This URL starts a download. Choose an HTML page instead.",
            "unsupported_content",
            status,
        );
    }
    checkDocumentSize(Number(headers["content-length"]), status);
    return status;
}

async function readPageText(page: Page, status: number) {
    const { title, excerpt, hasText } = await page.evaluate(() => {
        // biome-ignore lint/performance/useDomNodeTextContent: Only visible text can indicate a challenge or readable content.
        const text = document.body?.innerText ?? "";
        return {
            title: document.title,
            excerpt: text.slice(0, 50_000),
            hasText: !!text.trim(),
        };
    });
    const pageText = `${title}\n${excerpt}`.toLowerCase();
    const challenges = [
        "verify you are human",
        "checking your browser",
        "complete the security check",
    ];
    if (challenges.some((phrase) => pageText.includes(phrase))) {
        throw new FeedReadError(
            "This page requires a CAPTCHA or bot check that " +
                "feedfold cannot complete. Choose another page.",
            "access_blocked",
            status,
        );
    }
    return {
        title:
            singleLine(title) ||
            new URL(page.url()).hostname.replace(/^www\./, ""),
        hasText,
    };
}

interface Readiness {
    selectors: WebFeedSelectors | null;
    quietMs: number;
    timeoutMs: number;
    pendingBinding: string;
    itemTags: string[];
    excludedRegion: string;
}

// This function runs inside Chromium, including on sites that keep a live
// request open after they have finished showing the available entries.
async function waitForEntries({
    selectors,
    quietMs,
    timeoutMs,
    pendingBinding,
    itemTags,
    excludedRegion,
}: Readiness) {
    const pending = Reflect.get(
        window,
        pendingBinding,
    ) as () => Promise<number>;
    // Keep the evaluated code self-contained. The development compiler
    // wraps nested function declarations in a Node-only name helper.
    const entries = {
        linked(item: Element, selector: string) {
            const links =
                selector === ":scope"
                    ? [item]
                    : item.querySelectorAll(selector);
            for (const link of links) {
                const href =
                    link.getAttribute("href") ?? link.getAttribute("data-href");
                const url = href && URL.parse(href, location.href);
                if (
                    url &&
                    (url.protocol === "https:" || url.protocol === "http:")
                ) {
                    return true;
                }
            }
            return false;
        },
        hasSelection(tree: Document | ShadowRoot, selection: WebFeedSelectors) {
            try {
                for (const item of tree.querySelectorAll(selection.item)) {
                    if (
                        !item.closest(excludedRegion) &&
                        this.linked(item, selection.link)
                    ) {
                        return true;
                    }
                }
            } catch {
                // The server diagnoses invalid saved selectors once the document is quiet.
                return false;
            }
            return false;
        },
        hasGroup(parent: Element | ShadowRoot) {
            if (
                parent.children.length < 2 ||
                (parent instanceof Element && parent.closest(excludedRegion))
            ) {
                return false;
            }
            const seen = new Set<string>();
            for (const child of parent.children) {
                const tag = child.tagName.toLowerCase();
                if (!itemTags.includes(tag) || child.matches(excludedRegion)) {
                    continue;
                }
                const selector = child.matches("a[href]")
                    ? ":scope"
                    : "a[href]";
                if (!this.linked(child, selector)) {
                    continue;
                }
                if (seen.has(tag)) {
                    return true;
                }
                seen.add(tag);
            }
            return false;
        },
        hasEntries() {
            const trees: Array<Document | ShadowRoot> = [document];
            for (const tree of trees) {
                if (selectors && this.hasSelection(tree, selectors)) {
                    return true;
                }
                if (
                    !selectors &&
                    tree instanceof ShadowRoot &&
                    this.hasGroup(tree)
                ) {
                    return true;
                }
                for (const element of tree.querySelectorAll("*")) {
                    if (!selectors && this.hasGroup(element)) {
                        return true;
                    }
                    if (element.shadowRoot) {
                        trees.push(element.shadowRoot);
                    }
                }
            }
            return false;
        },
    };
    const start = performance.now();
    const minimumWait = Math.min(
        timeoutMs,
        Math.max(selectors ? 1000 : 3000, quietMs),
    );
    let lastChange = start;
    const observer = new MutationObserver(() => {
        lastChange = performance.now();
    });
    observer.observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
    });
    try {
        for (;;) {
            await new Promise((resolve) =>
                setTimeout(resolve, Math.min(100, quietMs)),
            );
            const elapsed = performance.now() - start;
            if (elapsed < minimumWait) {
                continue;
            }
            const idle = (await pending()) === 0;
            const quiet = performance.now() - lastChange >= quietMs;
            if (quiet && ((!selectors && idle) || entries.hasEntries())) {
                return true;
            }
            // A quiet page with no matching entries must reach selection repair.
            if (elapsed >= timeoutMs) {
                return quiet && idle;
            }
        }
    } finally {
        observer.disconnect();
    }
}

export async function renderPage(
    page: Page,
    url: string,
    config: WebFeedConfig | null,
    pendingBinding: string,
    timing: RenderTiming,
) {
    const response = await page.goto(url, {
        timeout: timing.timeoutMs,
        waitUntil: "commit",
    });
    const status = checkResponse(response);
    const domContentLoaded = await page
        .waitForLoadState("domcontentloaded", {
            timeout: Math.min(5_000, timing.timeoutMs),
        })
        .then(
            () => true,
            () => false,
        );
    await readPageText(page, status);

    const settled = await page.evaluate(waitForEntries, {
        selectors: config?.selectors ?? null,
        quietMs: timing.settleQuietMs,
        timeoutMs: timing.settleTimeoutMs,
        pendingBinding,
        itemTags: REPEATED_ITEM_TAGS,
        excludedRegion: EXCLUDED_REGION_SELECTOR,
    });
    if (!settled) {
        throw new FeedReadError(
            "This page's JavaScript did not finish in time. Try again.",
            "javascript_timeout",
            status,
        );
    }
    const { title, hasText } = await readPageText(page, status);
    const { html, hasShadowText } = await capturePage(page, status);
    if (!hasText && !hasShadowText) {
        if (!domContentLoaded) {
            throw new FeedReadError(
                "This page did not finish loading before feedfold " +
                    "could read it. Try again.",
                "javascript_timeout",
                status,
            );
        }
        throw new FeedReadError(
            "This page did not contain readable entries. Choose another page.",
            "unsupported_content",
            status,
        );
    }
    return {
        html,
        pageUrl: page.url(),
        title,
        httpStatus: status,
        domContentLoaded,
    };
}
