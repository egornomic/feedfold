import { ChevronDown } from "lucide-react";
import type { Article } from "../../../../shared/types";
import type { FeedActionHandler } from "../../../session/interface";
import { Menu, MenuPopup } from "../../../ui/menu";
import { xPostLabel } from "../../feeds/feed-format";
import { FeedActionMenuItems } from "../../feeds/feed-management";
import { articleDate, mediaTypeLabel } from "./article-format";
import { HiddenRules } from "./hidden-rules";

export function ArticleHeader({
    article,
    id,
    groupPositionId,
    onFeedAction,
}: {
    article: Article;
    id: string;
    groupPositionId?: string | undefined;
    onFeedAction: FeedActionHandler<number>;
}) {
    const feedId = article.feedId;
    const source =
        feedId === null ? (
            <bdi>{article.feedTitle}</bdi>
        ) : (
            <Menu.Root modal={false}>
                <Menu.Trigger
                    data-management-feed-id={article.feedId}
                    className="article-source-trigger"
                    aria-label={`${article.feedTitle} feed actions`}
                >
                    <bdi>{article.feedTitle}</bdi>
                    <ChevronDown aria-hidden="true" size={15} />
                </Menu.Trigger>
                <MenuPopup
                    positioner={{ align: "start" }}
                    id={`article-${article.id}-source-menu`}
                    className="article-source-menu context-action-menu"
                    aria-label={`${article.feedTitle} feed actions`}
                >
                    <FeedActionMenuItems
                        sourceKind={article.feedSourceKind}
                        onAction={(action, origin) => {
                            onFeedAction(feedId, action, origin);
                        }}
                    />
                </MenuPopup>
            </Menu.Root>
        );
    const views = article.media?.viewCount;
    const postLabel = xPostLabel(article.xPostKind);
    const repeatedHandle =
        article.author?.startsWith("@") &&
        (article.author === article.feedTitle ||
            article.feedTitle.endsWith(` / ${article.author}`));
    return (
        <header
            className="article-header"
            dir="auto"
            tabIndex={article.title ? undefined : -1}
            aria-describedby={
                article.title
                    ? undefined
                    : groupPositionId
                      ? `${id} ${groupPositionId}`
                      : id
            }
        >
            {article.title ? (
                <h2 id={id} tabIndex={-1} aria-describedby={groupPositionId}>
                    {article.url ? (
                        <a href={article.url} target="_blank" rel="noreferrer">
                            {article.title}
                            <span className="sr-only">
                                {" "}
                                (opens in a new tab)
                            </span>
                        </a>
                    ) : (
                        article.title
                    )}
                </h2>
            ) : null}
            <div
                className="article-source-row"
                id={article.title ? undefined : id}
            >
                {source}
                {postLabel && <span>{postLabel}</span>}
                <time dateTime={article.publishedAt ?? article.discoveredAt}>
                    <bdi>{articleDate(article)}</bdi>
                </time>
                {article.media ? (
                    <>
                        <span
                            className={`article-media-badge ${article.media.type}`}
                        >
                            {mediaTypeLabel(article)}
                        </span>
                        {views != null ? (
                            <span>
                                {new Intl.NumberFormat(undefined, {
                                    notation: "compact",
                                    maximumFractionDigits: 1,
                                }).format(views)}{" "}
                                {views === 1 ? "view" : "views"}
                            </span>
                        ) : null}
                    </>
                ) : null}
                {article.author && !repeatedHandle ? (
                    <span>
                        <bdi>{article.author}</bdi>
                    </span>
                ) : null}
            </div>
            {article.hiddenByRuleIds ? (
                <HiddenRules ids={article.hiddenByRuleIds} />
            ) : null}
        </header>
    );
}
