import { z } from "zod";
import {
    ARTICLE_SEARCH_MAX_LENGTH,
    MARK_READ_AGE_DAYS,
    MARK_READ_BATCH_SIZE,
    MAX_ARTICLE_PAGE_SIZE,
} from "../reading-options.js";
import { resourceId } from "./fields.js";

const articleFilters = z
    .object({
        state: z.enum(["all", "unread", "read", "saved", "hidden"]),
        feedId: resourceId.exactOptional(),
        folderId: resourceId.exactOptional(),
        search: z
            .string()
            .trim()
            .max(ARTICLE_SEARCH_MAX_LENGTH)
            .exactOptional(),
    })
    .strict();
const olderArticles = articleFilters.extend({
    olderThan: z.iso.datetime({ precision: 3 }),
    confirmedCount: z.number().int().positive(),
});

const pageLimit = z.number().int().min(1).max(MAX_ARTICLE_PAGE_SIZE);
const articleList = articleFilters.extend({
    state: articleFilters.shape.state.default("unread"),
    groupBy: z.literal("feed").exactOptional(),
    limit: pageLimit.exactOptional(),
    anchorId: resourceId.exactOptional(),
});
const openList = articleList.extend({
    previousSnapshot: z.uuid().exactOptional(),
});
const continuation = z.strictObject({
    cursor: z.string(),
    through: z.literal("story").exactOptional(),
});

export const readingInputs = {
    articles: z
        .union([continuation, openList])
        .refine(
            (request) =>
                !("cursor" in request) ||
                /^[0-9a-f-]{36}\.[0-9a-f]{8}$/.test(request.cursor),
            "This article page has expired. Reload the list.",
        ),
    updateArticleState: z.strictObject({
        id: resourceId,
        state: z
            .object({
                isRead: z.boolean().exactOptional(),
                isSaved: z.boolean().exactOptional(),
            })
            .strict()
            .refine(
                (state) =>
                    state.isRead !== undefined || state.isSaved !== undefined,
                "Choose whether to update read state or saved state.",
            ),
    }),
    previewMarkRead: articleFilters.extend({
        olderThanDays: z.literal(MARK_READ_AGE_DAYS, {
            error: "Choose one of the available age thresholds.",
        }),
    }),
    markRead: z.union([
        z
            .object({
                articleIds: z.array(resourceId).max(MARK_READ_BATCH_SIZE),
                opened: z.literal(true).exactOptional(),
            })
            .strict(),
        olderArticles,
    ]),
};

export type ArticleFilters = z.output<typeof articleFilters>;
export type ArticleQuery = z.output<typeof articleList>;
export type ArticleListRequest = z.output<typeof openList>;
export type ArticleContinuation = z.output<typeof continuation>;
export type ArticlePageRequest = z.output<typeof readingInputs.articles>;
export type ArticleStateInput = z.input<
    typeof readingInputs.updateArticleState
>;
export type MarkReadInput = z.input<typeof readingInputs.markRead>;
export type MarkReadPreviewInput = z.input<
    typeof readingInputs.previewMarkRead
>;
