import { telegramPostIdentity } from "../../../shared/telegram.js";
import type { Article } from "../../../shared/types.js";
import type { XPostKind } from "../../../shared/x.js";
import {
    mapArticleAiSummary,
    parseArticleMedia,
    type SummaryRow,
} from "../../queries/article-fields.js";
import { toBoolean } from "../../sqlite.js";

export type ArticleRow = Omit<
    Article,
    | "storyId"
    | "xPostKind"
    | "media"
    | "aiSummary"
    | "isRead"
    | "isSaved"
    | "memberships"
    | "hiddenByRuleIds"
> & {
    storyId: number | null;
    xPostKind: XPostKind | null;
    mediaJson: string | null;
    isRead: number;
    isSaved: number;
    memberships: string | null;
    hiddenByRuleIds?: string | null;
} & (SummaryRow | { text?: null });

export function mapArticle(row: ArticleRow): Article {
    const hiddenByRuleIds = row.hiddenByRuleIds
        ? (JSON.parse(row.hiddenByRuleIds) as number[])
        : undefined;
    const memberships = row.memberships
        ? (
              JSON.parse(row.memberships) as {
                  feedId: number;
                  visible: number;
              }[]
          ).map(({ feedId, visible }) => ({
              feedId,
              visible: toBoolean(visible),
          }))
        : undefined;
    return {
        id: row.id,
        ...(row.storyId !== null && { storyId: row.storyId }),
        ...(row.xPostKind !== null && { xPostKind: row.xPostKind }),
        contentRevision: row.contentRevision,
        feedId: row.feedId,
        feedTitle: row.feedTitle,
        feedSourceKind: row.feedSourceKind,
        folderId: row.folderId,
        title: row.title,
        url: row.url,
        author: row.author,
        publishedAt: row.publishedAt,
        discoveredAt: row.discoveredAt,
        summary: row.summary,
        imageUrl:
            row.imageUrl !== null && telegramPostIdentity(row.url)
                ? `/api/articles/${row.id}/telegram-media-preview`
                : row.imageUrl,
        media: parseArticleMedia(row.mediaJson),
        feedContentHtml: row.feedContentHtml,
        contentHtml: row.contentHtml,
        contentSource: row.contentSource,
        extractionStatus: row.extractionStatus,
        extractionError: row.extractionError,
        aiSummary: row.text == null ? null : mapArticleAiSummary(row),
        isRead: toBoolean(row.isRead),
        isSaved: toBoolean(row.isSaved),
        ...(hiddenByRuleIds?.length ? { hiddenByRuleIds } : {}),
        ...(memberships ? { memberships } : {}),
    };
}
