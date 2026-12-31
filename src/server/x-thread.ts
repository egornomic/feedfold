import { JSDOM } from "jsdom";
import { xPostId } from "../shared/x.js";
import { type fetchFeed, readFeedResponse, USER_AGENT } from "./feed-http.js";
import { QuotaExceededError } from "./quota.js";

// Nitter shows minutes on the page and whole seconds in RSS. X IDs
// encode milliseconds, so even posts in the same second stay in order.
export function xPublishedAt(id: string, rssDate?: string) {
    const time = Number(BigInt(id) >> 22n) + 1288834974657;
    if (rssDate && Date.parse(rssDate) !== Math.floor(time / 1000) * 1000) {
        return rssDate;
    }
    return new Date(time).toISOString();
}

// Reproduce the parts of a Nitter RSS item the reader uses. Leave out
// navigation, reply counts, and the rest of the surrounding conversation.
function postBody(body: Element, url: string) {
    const document = body.ownerDocument;
    const content = document.createElement("div");
    const text = body.querySelector(
        ":scope > .tweet-content, :scope > .quote-text",
    );
    if (text?.innerHTML) {
        const paragraph = document.createElement("p");
        paragraph.innerHTML = text.innerHTML.replaceAll("\n", "<br>");
        content.append(paragraph);
    }
    const attachments = body.querySelector(
        ":scope > .attachments, :scope > .quote-media-container > .attachments",
    );
    for (const media of attachments?.querySelectorAll(
        ".still-image, video[poster]",
    ) ?? []) {
        const image = document.createElement("img");
        if (media.tagName === "VIDEO") {
            image.src = media.getAttribute("poster") ?? "";
            const link = document.createElement("a");
            link.href = url;
            link.innerHTML = "<br>Video<br>";
            link.append(image);
            content.append(link);
        } else {
            image.src = media.getAttribute("href") ?? "";
            content.append(image);
        }
    }
    const quote = body.querySelector(":scope > .quote");
    const href = quote?.querySelector(".quote-link")?.getAttribute("href");
    if (quote && href) {
        const block = document.createElement("blockquote");
        const author = document.createElement("b");
        author.textContent =
            quote.querySelector(".username")?.textContent ?? "";
        const link = document.createElement("a");
        link.href = new URL(href, url).href;
        link.textContent = link.href;
        const cite = document.createElement("cite");
        cite.append(link);
        const footer = document.createElement("footer");
        footer.append("— ", cite);
        block.append(
            author,
            "\n",
            ...postBody(quote, link.href).childNodes,
            footer,
        );
        content.append(block);
    }
    return content;
}

function parseXThread(source: string, account: string, requestedId: string) {
    const thread = JSDOM.fragment(source).querySelector(".main-thread");
    if (!thread) {
        return null;
    }
    // Only the contiguous same-author chain through #m belongs to this post.
    // The replies section and nested quotes can also contain the author's posts.
    const posts = [];
    let found = false;
    for (const item of thread.querySelectorAll(
        ":scope > .before-tweet > .timeline-item, :scope > #m > .timeline-item, :scope > .after-tweet > .timeline-item",
    )) {
        const body = item.querySelector(":scope > .tweet-body");
        const link = body
            ?.querySelector(".tweet-header .tweet-date a")
            ?.getAttribute("href");
        const path = URL.parse(link ?? "", "https://x.com")?.pathname;
        const [, author, id] = path?.match(/^\/(\w+)\/status\/(\d+)$/) ?? [];
        const replyTo = body
            ?.querySelector(":scope > .replying-to a")
            ?.textContent?.slice(1);
        const main = item.parentElement?.id === "m";
        const toOther =
            replyTo && replyTo.toLowerCase() !== account.toLowerCase();
        if (
            !body ||
            !id ||
            !author ||
            author.toLowerCase() !== account.toLowerCase() ||
            (!main && toOther)
        ) {
            if (found) {
                break;
            }
            posts.length = 0;
            continue;
        }
        if (main) {
            if (id !== requestedId) {
                return null;
            }
            // Nitter can list other participants but omit the author.
            // A visible same-author parent takes precedence over that list.
            if (toOther && !posts.length) {
                return { posts: [], more: [], replyId: id };
            }
            found = true;
        }
        const url = `https://x.com${path}#m`;
        posts.push({
            externalId: id,
            url,
            author: `@${author}`,
            publishedAt: xPublishedAt(id),
            feedContentHtml: postBody(body, url).innerHTML,
        });
    }
    if (!found) {
        return null;
    }
    // Long threads have links to the first or last visible post. Only
    // expand a post from this chain, never links in the replies section.
    const more = [];
    for (const link of thread.querySelectorAll(
        ":scope > .before-tweet > .earlier-replies > a, :scope > .after-tweet > .more-replies > a",
    )) {
        const id = xPostId(
            URL.parse(link.getAttribute("href") ?? "", "https://x.com")?.href,
        );
        if (
            id &&
            (id === posts[0]?.externalId || id === posts.at(-1)?.externalId)
        ) {
            more.push(id);
        }
    }
    return { posts, more, replyId: null };
}

type ThreadPage = NonNullable<ReturnType<typeof parseXThread>>;

// Recheck active conversations every half hour, older ones once a day.
// A new self-reply in either feed has a new ID and is checked immediately.
const DAY = 24 * 60 * 60_000;
const verified = new Map<string, { page: ThreadPage; expiresAt: number }>();

async function fetchPage(
    instance: string,
    account: string,
    postId: string,
    fetcher: typeof fetchFeed,
    signal: AbortSignal,
) {
    const url = `${instance}/${account}/status/${postId}`;
    const cached = verified.get(url);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.page;
    }
    if (signal.aborted) {
        return null;
    }
    try {
        const response = await fetcher(url, {
            headers: { Accept: "text/html", "User-Agent": USER_AGENT },
            redirect: "follow",
            signal,
        });
        if (!response.ok) {
            await response.body?.cancel();
            return null;
        }
        const page = parseXThread(
            await readFeedResponse(response),
            account,
            postId,
        );
        if (page) {
            const oldest = verified.keys().next().value;
            if (oldest && verified.size >= 256) {
                verified.delete(oldest);
            }
            const now = Date.now();
            const latest = page.posts.at(-1)?.publishedAt;
            const active = latest && now - Date.parse(latest) < DAY;
            verified.set(url, {
                page,
                expiresAt: now + (active ? 30 * 60_000 : DAY),
            });
        }
        return page;
    } catch (error) {
        if (error instanceof QuotaExceededError) {
            throw error;
        }
        // A missing conversation page must not discard the RSS posts.
        return null;
    }
}

export async function fetchXThread(
    account: string,
    postId: string,
    instances: string[],
    fetcher: typeof fetchFeed,
    signal: AbortSignal,
) {
    for (const instance of instances) {
        const posts = new Map<string, ThreadPage["posts"][number]>();
        // Allow two continuation pages within the same time budget.
        const queue = new Set([postId]);
        for (const id of queue) {
            const page = await fetchPage(
                instance,
                account,
                id,
                fetcher,
                signal,
            );
            if (!page) {
                continue;
            }
            if (page.replyId === postId) {
                return { ...page, instance };
            }
            for (const post of page.posts) {
                posts.set(post.externalId, post);
            }
            for (const next of page.more) {
                if (queue.size < 3) {
                    queue.add(next);
                }
            }
        }
        if (posts.size) {
            return {
                instance,
                replyId: null,
                posts: [...posts.values()].sort((a, b) =>
                    Number(BigInt(a.externalId) - BigInt(b.externalId)),
                ),
            };
        }
    }
    return null;
}
