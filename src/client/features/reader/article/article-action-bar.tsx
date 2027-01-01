import {
    ArrowLeft,
    ArrowRight,
    BookOpenText,
    ChevronDown,
    Copy,
    Download,
    Ellipsis,
    ExternalLink,
    FileText,
    Languages,
    LoaderCircle,
    Mail,
    MailOpen,
    MessageSquareText,
    RefreshCw,
    Rss,
    Sparkles,
    Star,
} from "lucide-react";
import type { AppSettings } from "../../../../shared/types";
import { Menu, MenuItem, MenuPopup } from "../../../ui/menu";
import { readerKeys, shortcutLabel } from "../../navigation/shortcuts";
import type { ArticleActions } from "../article-actions";
import type { ArticleEnrichmentController } from "../article-enrichment";
import type { ArticleView } from "../interaction/article-transition";

const fullTextButtons = {
    loading: { label: "Loading the full article", Icon: LoaderCircle },
    visible: { label: "Show feed text", Icon: Rss },
    failed: { label: "Retry full article", Icon: RefreshCw },
    cached: { label: "Show full article", Icon: FileText },
    available: { label: "Load full article", Icon: Download },
};

export function ArticleActionBar({
    view: {
        article,
        text: { fullContent },
        summaryState,
        translationState,
    },
    settings: { translationLanguage, customPrompts, singleKeyShortcuts },
    actions,
    enrichment,
    canPrevious,
    canNext,
}: {
    view: ArticleView;
    settings: AppSettings;
    actions: ArticleActions;
    enrichment: Pick<
        ArticleEnrichmentController,
        | "toggleFullContent"
        | "runArticleSummaryPrompt"
        | "toggleArticleTranslation"
    >;
    canPrevious: boolean;
    canNext: boolean;
}) {
    const summaryMenuId = `article-${article.id}-summary-menu`;
    const moreMenuId = `article-${article.id}-more-menu`;
    const fullText =
        fullContent === "unavailable" ? null : fullTextButtons[fullContent];
    const fullContentLoading = fullContent === "loading";
    const summaryOpen = summaryState.kind !== "closed";
    const translationLabel =
        translationState.kind === "translating"
            ? `Translating to ${translationLanguage}`
            : translationState.kind === "translated"
              ? "Show original article"
              : translationState.kind === "failed"
                ? `Retry ${translationLanguage} translation`
                : `Translate to ${translationLanguage}`;
    const readLabel = article.isRead ? "Mark as unread" : "Mark as read";
    const savedLabel = article.isSaved ? "Remove from Saved" : "Save article";
    function buttonLabel(label: string, key: string) {
        const text = shortcutLabel(label, key, singleKeyShortcuts);
        return { "aria-label": text, "data-tooltip": text };
    }
    return (
        <div
            className="article-actions"
            role="toolbar"
            aria-label="Article actions"
        >
            <button
                className="article-navigation-action"
                type="button"
                disabled={!canPrevious}
                onClick={() => void actions.moveArticle(-1)}
                {...buttonLabel("Previous article", readerKeys.previous)}
            >
                <ArrowLeft aria-hidden="true" size={16} />
            </button>
            <button
                className="article-navigation-action"
                type="button"
                disabled={!canNext}
                onClick={() => void actions.moveArticle(1)}
                {...buttonLabel("Next article", readerKeys.next)}
            >
                <ArrowRight aria-hidden="true" size={16} />
            </button>
            <span className="action-divider" aria-hidden="true" />
            {fullText ? (
                <button
                    className="full-content-action"
                    type="button"
                    disabled={fullContentLoading}
                    aria-pressed={fullContent === "visible"}
                    onClick={() => void enrichment.toggleFullContent(article)}
                    {...buttonLabel(fullText.label, readerKeys.fullText)}
                >
                    <fullText.Icon
                        className={fullContentLoading ? "spin" : undefined}
                        aria-hidden="true"
                        size={16}
                    />
                </button>
            ) : null}
            <Menu.Root modal={false}>
                <Menu.Trigger
                    className="summary-action"
                    aria-pressed={summaryOpen}
                    aria-label="Choose an AI action"
                    data-tooltip="Choose an AI action"
                >
                    {summaryState.kind === "loading" ? (
                        <LoaderCircle
                            className="spin"
                            aria-hidden="true"
                            size={16}
                        />
                    ) : summaryState.kind === "closed" &&
                      summaryState.failed ? (
                        <RefreshCw aria-hidden="true" size={16} />
                    ) : (
                        <Sparkles
                            aria-hidden="true"
                            size={16}
                            fill={summaryOpen ? "currentColor" : "none"}
                        />
                    )}
                    <ChevronDown
                        className="summary-action-chevron"
                        aria-hidden="true"
                        size={10}
                    />
                </Menu.Trigger>
                <MenuPopup
                    positioner={{ align: "start" }}
                    id={summaryMenuId}
                    className="summary-prompt-menu context-action-menu"
                    aria-label="AI actions"
                >
                    <MenuItem
                        onClick={() => {
                            enrichment.runArticleSummaryPrompt(article, null);
                        }}
                    >
                        <Sparkles aria-hidden="true" size={15} />
                        <span>Summarize</span>
                        {singleKeyShortcuts && <kbd>{readerKeys.summary}</kbd>}
                    </MenuItem>
                    {customPrompts.length > 0 ? (
                        <hr className="context-menu-separator" />
                    ) : null}
                    {customPrompts.map((prompt) => (
                        <MenuItem
                            key={prompt.id}
                            onClick={() => {
                                enrichment.runArticleSummaryPrompt(
                                    article,
                                    prompt.id,
                                );
                            }}
                        >
                            <MessageSquareText aria-hidden="true" size={15} />
                            <span>{prompt.name}</span>
                        </MenuItem>
                    ))}
                </MenuPopup>
            </Menu.Root>
            <button
                className="translation-action"
                type="button"
                disabled={translationState.kind === "translating"}
                aria-pressed={translationState.kind === "translated"}
                onClick={() => enrichment.toggleArticleTranslation(article)}
                {...buttonLabel(translationLabel, readerKeys.translate)}
            >
                {translationState.kind === "translating" ? (
                    <LoaderCircle
                        className="spin"
                        aria-hidden="true"
                        size={16}
                    />
                ) : translationState.kind === "translated" ? (
                    <BookOpenText aria-hidden="true" size={16} />
                ) : (
                    <Languages aria-hidden="true" size={16} />
                )}
            </button>
            <span className="action-divider" aria-hidden="true" />
            <button
                className="read-state-action"
                type="button"
                {...buttonLabel(readLabel, readerKeys.read)}
                aria-pressed={article.isRead}
                onClick={() => actions.toggleRead(article)}
            >
                {article.isRead ? (
                    <MailOpen aria-hidden="true" size={16} />
                ) : (
                    <Mail aria-hidden="true" size={16} />
                )}
            </button>
            <button
                className={`save-state-action${article.isSaved ? " is-saved" : ""}`}
                type="button"
                aria-pressed={article.isSaved}
                onClick={() => actions.toggleSave(article)}
                {...buttonLabel(savedLabel, readerKeys.save)}
            >
                <Star
                    aria-hidden="true"
                    size={16}
                    fill={article.isSaved ? "currentColor" : "none"}
                />
            </button>
            <button
                className="copy-action"
                type="button"
                onClick={() => void actions.copyArticleUrl(article)}
                {...buttonLabel("Copy article link", readerKeys.copy)}
            >
                <Copy aria-hidden="true" size={16} />
            </button>
            <button
                className="open-source-action"
                type="button"
                onClick={() => actions.openArticleSource(article)}
                {...buttonLabel("Open article source", readerKeys.source)}
            >
                <ExternalLink aria-hidden="true" size={16} />
            </button>
            <Menu.Root modal={false}>
                <Menu.Trigger
                    className="article-more-action"
                    aria-label="More article actions"
                    data-tooltip="More article actions"
                >
                    <Ellipsis aria-hidden="true" size={18} />
                </Menu.Trigger>
                <MenuPopup
                    positioner={{ side: "top", align: "end", sideOffset: 8 }}
                    id={moreMenuId}
                    className="article-more-menu context-action-menu"
                    aria-label="More article actions"
                >
                    {fullText ? (
                        <>
                            <MenuItem
                                disabled={fullContentLoading}
                                onClick={() => {
                                    void enrichment.toggleFullContent(article);
                                }}
                            >
                                <fullText.Icon
                                    className={
                                        fullContentLoading ? "spin" : undefined
                                    }
                                    aria-hidden="true"
                                    size={15}
                                />
                                <span>{fullText.label}</span>
                                {singleKeyShortcuts && (
                                    <kbd>{readerKeys.fullText}</kbd>
                                )}
                            </MenuItem>
                            <hr className="context-menu-separator" />
                        </>
                    ) : null}
                    <MenuItem
                        disabled={translationState.kind === "translating"}
                        onClick={() => {
                            enrichment.toggleArticleTranslation(article);
                        }}
                    >
                        {translationState.kind === "translating" ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={15}
                            />
                        ) : translationState.kind === "translated" ? (
                            <BookOpenText aria-hidden="true" size={15} />
                        ) : (
                            <Languages aria-hidden="true" size={15} />
                        )}
                        <span>{translationLabel}</span>
                        {singleKeyShortcuts && (
                            <kbd>{readerKeys.translate}</kbd>
                        )}
                    </MenuItem>
                    <hr className="context-menu-separator" />
                    <MenuItem
                        onClick={() => {
                            actions.toggleRead(article);
                        }}
                    >
                        {article.isRead ? (
                            <Mail aria-hidden="true" size={15} />
                        ) : (
                            <MailOpen aria-hidden="true" size={15} />
                        )}
                        <span>{readLabel}</span>
                        {singleKeyShortcuts && <kbd>{readerKeys.read}</kbd>}
                    </MenuItem>
                    <hr className="context-menu-separator" />
                    <MenuItem
                        onClick={() => {
                            void actions.copyArticleUrl(article);
                        }}
                    >
                        <Copy aria-hidden="true" size={15} />
                        <span>Copy article link</span>
                        {singleKeyShortcuts && <kbd>{readerKeys.copy}</kbd>}
                    </MenuItem>
                    <MenuItem
                        onClick={() => {
                            actions.openArticleSource(article);
                        }}
                    >
                        <ExternalLink aria-hidden="true" size={15} />
                        <span>Open article source</span>
                        {singleKeyShortcuts && <kbd>{readerKeys.source}</kbd>}
                    </MenuItem>
                </MenuPopup>
            </Menu.Root>
        </div>
    );
}
