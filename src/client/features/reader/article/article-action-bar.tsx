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
    type LucideIcon,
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
import { readerShortcuts, shortcutLabel } from "../../navigation/shortcuts";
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

interface ArticleCommand {
    label: string;
    shortcut: string;
    Icon: LucideIcon;
    busy?: boolean;
    onClick: () => void;
}

function translationButton(
    state: ArticleView["translationState"]["kind"],
    language: string,
) {
    switch (state) {
        case "translating":
            return {
                label: `Translating to ${language}`,
                Icon: LoaderCircle,
                busy: true,
            };
        case "translated":
            return { label: "Show original article", Icon: BookOpenText };
        case "failed":
            return { label: `Retry ${language} translation`, Icon: Languages };
        default:
            return { label: `Translate to ${language}`, Icon: Languages };
    }
}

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
    const summaryOpen = summaryState.kind !== "closed";
    // The toolbar and the phone menu offer the same actions.
    const fullText =
        fullContent === "unavailable"
            ? null
            : {
                  ...fullTextButtons[fullContent],
                  shortcut: readerShortcuts.fullText,
                  busy: fullContent === "loading",
                  onClick: () => void enrichment.toggleFullContent(article),
              };
    const translation = {
        ...translationButton(translationState.kind, translationLanguage),
        shortcut: readerShortcuts.translate,
        onClick: () => enrichment.toggleArticleTranslation(article),
    };
    const read = {
        label: article.isRead ? "Mark as unread" : "Mark as read",
        Icon: article.isRead ? MailOpen : Mail,
        shortcut: readerShortcuts.read,
        onClick: () => actions.toggleRead(article),
    };
    const copy = {
        label: "Copy article link",
        Icon: Copy,
        shortcut: readerShortcuts.copy,
        onClick: () => void actions.copyArticleUrl(article),
    };
    const source = {
        label: "Open article source",
        Icon: ExternalLink,
        shortcut: readerShortcuts.source,
        onClick: () => actions.openArticleSource(article),
    };
    const savedLabel = article.isSaved ? "Remove from Saved" : "Save article";
    function buttonLabel(label: string, key: string) {
        const text = shortcutLabel(label, key, singleKeyShortcuts);
        return { "aria-label": text, "data-tooltip": text };
    }

    function toolbarButton(
        { label, shortcut, Icon, busy, onClick }: ArticleCommand,
        className: string,
        pressed?: boolean,
    ) {
        return (
            <button
                type="button"
                className={className}
                disabled={busy}
                aria-pressed={pressed}
                onClick={onClick}
                {...buttonLabel(label, shortcut)}
            >
                <Icon
                    className={busy ? "spin" : undefined}
                    aria-hidden="true"
                    size={16}
                />
            </button>
        );
    }

    function menuItem({
        label,
        shortcut,
        Icon,
        busy,
        onClick,
    }: ArticleCommand) {
        return (
            <MenuItem disabled={busy} onClick={onClick}>
                <Icon
                    className={busy ? "spin" : undefined}
                    aria-hidden="true"
                    size={15}
                />
                <span>{label}</span>
                {singleKeyShortcuts && <kbd>{shortcut}</kbd>}
            </MenuItem>
        );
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
                {...buttonLabel("Previous article", readerShortcuts.previous)}
            >
                <ArrowLeft aria-hidden="true" size={16} />
            </button>
            <button
                className="article-navigation-action"
                type="button"
                disabled={!canNext}
                onClick={() => void actions.moveArticle(1)}
                {...buttonLabel("Next article", readerShortcuts.next)}
            >
                <ArrowRight aria-hidden="true" size={16} />
            </button>
            <span className="action-divider" aria-hidden="true" />
            {fullText &&
                toolbarButton(
                    fullText,
                    "full-content-action",
                    fullContent === "visible",
                )}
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
                        {singleKeyShortcuts && (
                            <kbd>{readerShortcuts.summary}</kbd>
                        )}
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
            {toolbarButton(
                translation,
                "translation-action",
                translationState.kind === "translated",
            )}
            <span className="action-divider" aria-hidden="true" />
            {toolbarButton(read, "read-state-action", article.isRead)}
            <button
                className={`save-state-action${article.isSaved ? " is-saved" : ""}`}
                type="button"
                aria-pressed={article.isSaved}
                onClick={() => actions.toggleSave(article)}
                {...buttonLabel(savedLabel, readerShortcuts.save)}
            >
                <Star
                    aria-hidden="true"
                    size={16}
                    fill={article.isSaved ? "currentColor" : "none"}
                />
            </button>
            {article.url && (
                <>
                    {toolbarButton(copy, "copy-action")}
                    {toolbarButton(source, "open-source-action")}
                </>
            )}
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
                    {fullText && (
                        <>
                            {menuItem(fullText)}
                            <hr className="context-menu-separator" />
                        </>
                    )}
                    {menuItem(translation)}
                    <hr className="context-menu-separator" />
                    {/* The menu shows the target state. The toolbar shows the current state. */}
                    {menuItem({
                        ...read,
                        Icon: article.isRead ? Mail : MailOpen,
                    })}
                    {article.url && (
                        <>
                            <hr className="context-menu-separator" />
                            {menuItem(copy)}
                            {menuItem(source)}
                        </>
                    )}
                </MenuPopup>
            </Menu.Root>
        </div>
    );
}
