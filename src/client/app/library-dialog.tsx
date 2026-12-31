import { Folder, MousePointer2, Rss, Trash2, X } from "lucide-react";
import { lazy, type ReactNode, useCallback, useEffect, useRef } from "react";
import type {
    BootstrapData,
    Feed,
    Folder as FolderType,
} from "../../shared/types";
import {
    AddFeedToFolderForm,
    DeleteFolderForm,
    MoveFeedForm,
    RenameFeedForm,
    UnsubscribeForm,
} from "../features/feeds/feed-actions";
import { WebFeedSelectionPanel } from "../features/feeds/feed-selection";
import { FeedSettingsPanel } from "../features/feeds/feed-settings";
import type { RuleFormPreset } from "../features/rules/rule-draft";
import type { LibraryMutations } from "../library/use-library";
import type { ManagementRequest } from "../session/interface";
import { Modal, useDialog } from "../ui/dialog";
import "../ui/editor.css";

const FolderForm = lazy(async () => ({
    default: (await import("../features/feeds/folder-form")).FolderForm,
}));
const RuleForm = lazy(async () => ({
    default: (await import("../features/rules/rule-form")).RuleForm,
}));

function DialogHeading({
    icon,
    title,
    detail,
    onClose,
}: {
    icon: ReactNode;
    title: string;
    detail: string;
    onClose: () => void;
}) {
    return (
        <header className="management-dialog-heading">
            <span className="dialog-icon" aria-hidden="true">
                {icon}
            </span>
            <div>
                <h2 id="management-dialog-title">{title}</h2>
                <p>{detail}</p>
            </div>
            <button
                className="icon-button"
                type="button"
                onClick={onClose}
                aria-label="Close dialog"
            >
                <X aria-hidden="true" size={18} />
            </button>
        </header>
    );
}

interface LibraryDialogProps {
    request: ManagementRequest;
    bootstrap: BootstrapData;
    mutations: LibraryMutations;
    onClose: () => void;
    onRefresh: (feedId: number) => Promise<void>;
    onMoveFeed: (feed: Feed, folderId: number | null) => Promise<boolean>;
    onUnsubscribe: (feed: Feed) => Promise<boolean>;
    showToast: (message: string) => void;
}

function editorFor(
    {
        request,
        bootstrap,
        mutations,
        onRefresh,
        onMoveFeed,
        onUnsubscribe,
        showToast,
    }: LibraryDialogProps,
    close: () => void,
) {
    const form = { mutations, onClose: close, showToast };

    function editor(
        title: string,
        detail: string,
        icon: ReactNode,
        content: ReactNode,
    ) {
        return {
            label: undefined,
            content: (
                <>
                    <DialogHeading
                        title={title}
                        detail={detail}
                        icon={icon}
                        onClose={close}
                    />
                    {content}
                </>
            ),
        };
    }

    function rule(preset: RuleFormPreset) {
        return {
            label: preset.content ? "Hide from article" : "Create rule",
            content: (
                <RuleForm
                    bootstrap={bootstrap}
                    preset={preset}
                    mutations={mutations}
                    onCancel={close}
                    onSaved={(saved) => {
                        showToast(`Added ${saved.name}`);
                        close();
                    }}
                    showToast={showToast}
                />
            ),
        };
    }

    function folderForm(
        initial?: FolderType,
        defaultParentId: number | null = null,
    ) {
        return (
            <div className="management-dialog-body">
                <FolderForm
                    bootstrap={bootstrap}
                    initial={initial}
                    defaultParentId={defaultParentId}
                    mutations={mutations}
                    onCancel={close}
                    onSaved={(saved) => {
                        showToast(
                            `${initial ? "Saved" : "Created"} ${saved.name}`,
                        );
                        close();
                    }}
                    showToast={showToast}
                />
            </div>
        );
    }

    if ("feedId" in request) {
        const feed = bootstrap.feeds.find((item) => item.id === request.feedId);
        if (!feed) {
            return null;
        }
        switch (request.kind) {
            case "feed-settings":
                return editor(
                    feed.title,
                    "Feed details and refresh status",
                    <Rss size={16} />,
                    <FeedSettingsPanel
                        {...form}
                        bootstrap={bootstrap}
                        feed={feed}
                        onRefresh={onRefresh}
                    />,
                );
            case "web-feed-selection":
                return editor(
                    "Edit page selection",
                    feed.title,
                    <MousePointer2 size={16} />,
                    <WebFeedSelectionPanel {...form} feed={feed} />,
                );
            case "rename-feed":
                return editor(
                    "Rename feed",
                    feed.title,
                    <Rss size={16} />,
                    <RenameFeedForm {...form} feed={feed} />,
                );
            case "move-feed":
                return editor(
                    "Move to folder",
                    feed.title,
                    <Rss size={16} />,
                    <MoveFeedForm
                        feed={feed}
                        folders={bootstrap.folders}
                        onMoveFeed={onMoveFeed}
                        onClose={close}
                    />,
                );
            case "unsubscribe-feed":
                return editor(
                    "Unsubscribe from this feed?",
                    feed.title,
                    <Trash2 size={16} />,
                    <UnsubscribeForm
                        feed={feed}
                        onUnsubscribe={onUnsubscribe}
                        onClose={close}
                    />,
                );
            case "create-feed-rule":
                return rule({ feedId: feed.id });
        }
    }

    if (request.kind === "create-content-rule") {
        const { article, pattern, full, sourceLine } = request;
        return rule({
            feedId: article.feedId,
            pattern,
            content: { article, full, sourceLine },
        });
    }
    const icon = <Folder size={16} />;
    if (request.kind === "create-folder") {
        return editor(
            "Add folder",
            "Organize subscriptions",
            icon,
            folderForm(),
        );
    }
    const folder = bootstrap.folders.find(
        (item) => item.id === request.folderId,
    );
    if (!folder) {
        return null;
    }
    switch (request.kind) {
        case "folder-settings":
            return editor(
                "Folder settings",
                folder.name,
                icon,
                folderForm(folder),
            );
        case "create-subfolder":
            return editor(
                "Add subfolder",
                folder.name,
                icon,
                folderForm(undefined, folder.id),
            );
        case "delete-folder":
            return editor(
                "Delete this folder?",
                folder.name,
                <Trash2 size={16} />,
                <DeleteFolderForm {...form} folder={folder} />,
            );
        case "add-feed-to-folder":
            return editor(
                "Move feed to folder",
                folder.name,
                icon,
                <AddFeedToFolderForm
                    folder={folder}
                    feeds={bootstrap.feeds}
                    onMoveFeed={onMoveFeed}
                    onClose={close}
                />,
            );
        case "create-folder-rule":
            return rule({ folderId: folder.id });
    }
}

// A moved or removed item may no longer have its original menu trigger.
function restoreFocus(original: Element | null, request: ManagementRequest) {
    const feedSelector =
        "feedId" in request
            ? `[data-management-feed-id="${request.feedId}"]`
            : null;
    const folderSelector =
        "folderId" in request
            ? `[data-management-folder-id="${request.folderId}"]`
            : null;
    if (original instanceof HTMLElement && original.isConnected) {
        original.focus({ preventScroll: true });
        return;
    }
    const selectors = [
        feedSelector,
        folderSelector,
        ".menu-button",
        "[data-management-focus-fallback]",
    ];
    for (const selector of selectors) {
        if (!selector) {
            continue;
        }
        for (const candidate of document.querySelectorAll<HTMLElement>(
            selector,
        )) {
            const bounds = candidate.getBoundingClientRect();
            if (
                !candidate.closest("[inert]") &&
                bounds.width > 0 &&
                bounds.height > 0 &&
                bounds.right > 0 &&
                bounds.bottom > 0 &&
                bounds.left < window.innerWidth &&
                bounds.top < window.innerHeight &&
                (!(candidate instanceof HTMLButtonElement) ||
                    !candidate.disabled)
            ) {
                candidate.focus({ preventScroll: true });
                return;
            }
        }
    }
}

export default function LibraryDialog(props: LibraryDialogProps) {
    const { request, onClose } = props;
    const original = useRef(document.activeElement);
    const closed = useRef(false);
    const finishClose = useCallback(() => {
        if (closed.current) {
            return;
        }
        closed.current = true;
        onClose();
        window.requestAnimationFrame(() =>
            restoreFocus(original.current, request),
        );
    }, [onClose, request]);

    const dialog = useDialog(finishClose, { openRequest: request });
    const editor = editorFor(props, dialog.close);
    const targetRemoved = editor === null;
    useEffect(() => {
        if (targetRemoved) {
            finishClose();
        }
    }, [targetRemoved, finishClose]);

    if (!editor) {
        return null;
    }
    return (
        <Modal
            dialog={dialog}
            origin={request.origin}
            finalFocus={false}
            className={`management-dialog${request.kind === "web-feed-selection" ? " is-wide" : ""}`}
            aria-labelledby={
                editor.label ? undefined : "management-dialog-title"
            }
            aria-label={editor.label}
        >
            {editor.content}
        </Modal>
    );
}
