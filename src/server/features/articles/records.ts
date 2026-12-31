import { telegramPostIdentity } from "../../../shared/telegram.js";
import type {
    Article,
    ArticleMedia,
    FeedSourceKind,
} from "../../../shared/types.js";
import type { XPostKind } from "../../../shared/x.js";
import { type Row, toBoolean } from "../../sqlite.js";
import { mapArticleAiSummary } from "../ai/records.js";

export function parseArticleMedia(value: unknown): ArticleMedia | null {
    return value === null ? null : (JSON.parse(String(value)) as ArticleMedia);
}

export function mapArticle(row: Row): Article {
    const id = Number(row.id);
    const url = row.url === null ? null : String(row.url);
    const hiddenByRuleIds = row.hiddenByRuleIds
        ? (JSON.parse(String(row.hiddenByRuleIds)) as number[])
        : undefined;
    return {
        id,
        ...(row.storyId ? { storyId: Number(row.storyId) } : {}),
        ...(row.xPostKind ? { xPostKind: row.xPostKind as XPostKind } : {}),
        contentRevision: Number(row.contentRevision),
        feedId: row.feedId === null ? null : Number(row.feedId),
        feedTitle: String(row.feedTitle),
        feedSourceKind: row.feedSourceKind as FeedSourceKind,
        folderId: row.folderId === null ? null : Number(row.folderId),
        title: String(row.title),
        url,
        author: row.author === null ? null : String(row.author),
        publishedAt: row.publishedAt === null ? null : String(row.publishedAt),
        discoveredAt: String(row.discoveredAt),
        summary: String(row.summary),
        imageUrl:
            row.imageUrl === null
                ? null
                : telegramPostIdentity(url)
                  ? `/api/articles/${id}/telegram-media-preview`
                  : String(row.imageUrl),
        media: parseArticleMedia(row.mediaJson),
        feedContentHtml:
            row.feedContentHtml === null ? null : String(row.feedContentHtml),
        contentHtml: row.contentHtml === null ? null : String(row.contentHtml),
        contentSource:
            row.contentSource === "article" || row.contentSource === "feed"
                ? row.contentSource
                : null,
        extractionStatus: row.extractionStatus as Article["extractionStatus"],
        extractionError:
            row.extractionError === null ? null : String(row.extractionError),
        aiSummary: mapArticleAiSummary(row),
        isRead: toBoolean(row.isRead),
        isSaved: toBoolean(row.isSaved),
        ...(hiddenByRuleIds?.length ? { hiddenByRuleIds } : {}),
        ...(row.memberships
            ? {
                  memberships: (
                      JSON.parse(String(row.memberships)) as {
                          feedId: number;
                          visible: number;
                      }[]
                  ).map(({ feedId, visible }) => ({
                      feedId,
                      visible: toBoolean(visible),
                  })),
              }
            : {}),
    };
}
