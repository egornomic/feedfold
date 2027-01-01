import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { telegramPostIdentity } from "../../../shared/telegram";
import type { Article } from "../../../shared/types";
import { xVideoPostIds } from "../../../shared/x";
import { pendingArticleEdits } from "../../library/article-edits";
import {
    articleQuery,
    telegramArticleMediaQuery,
    xArticleMediaQuery,
} from "../../library/queries";

function preloadLeadImage(html: string | null) {
    if (!html?.includes("<img")) {
        return;
    }
    const template = document.createElement("template");
    template.innerHTML = html;
    const source = template.content.querySelector<HTMLImageElement>(
        "img:not([loading='lazy' i])",
    );
    if (!source || source.closest("picture")) {
        return;
    }
    const image = new Image();
    image.fetchPriority = "low";
    image.referrerPolicy = "no-referrer";
    image.sizes = source.sizes;
    image.srcset = source.srcset;
    image.src = source.src;
}

// The active query owns loading, retry and error feedback. A preload only
// warms the cache and starts media requests while the article is nearby.
export function useArticlePreload(row: Article | undefined) {
    const client = useQueryClient();
    const id = row?.id;
    const revision = row?.contentRevision;
    useEffect(() => {
        if (id === undefined || revision === undefined) {
            return;
        }
        const options = articleQuery(id);
        const cached = client.getQueryData(options.queryKey);
        if (cached && cached.contentRevision >= revision) {
            return;
        }
        if (pendingArticleEdits(client).has(id)) {
            return;
        }
        let nearby = true;
        void client.prefetchQuery({ ...options, staleTime: 0 }).then(() => {
            const article = client.getQueryData(options.queryKey);
            if (!nearby || !article) {
                return;
            }
            const { url, feedContentHtml } = article;
            preloadLeadImage(feedContentHtml);
            for (const postId of xVideoPostIds(url, feedContentHtml)) {
                void client.prefetchQuery(xArticleMediaQuery(id, postId));
            }
            if (telegramPostIdentity(url)) {
                void client.prefetchQuery(telegramArticleMediaQuery(id));
            }
        });
        return () => {
            nearby = false;
        };
    }, [client, id, revision]);
}
