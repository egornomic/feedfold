import { useMutation } from "@tanstack/react-query";
import {
    Check,
    CheckCircle2,
    Folder,
    LoaderCircle,
    Trash2,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Feed, Folder as FolderType } from "../../../shared/types";
import { errorMessage } from "../../api/api-contract";
import type { LibraryMutations } from "../../library/use-library";
import { DialogError } from "../../ui/dialog";
import { DropdownSelect } from "../../ui/dropdown";
import { folderPathLabel } from "./folder-hierarchy";

type MoveFeed = (feed: Feed, folderId: number | null) => Promise<boolean>;

function ActionForm({
    children,
    onSubmit,
    onClose,
    cancel = "Cancel",
    submit,
    disabled = false,
    kind,
}: {
    children: ReactNode;
    onSubmit: () => Promise<boolean>;
    onClose: () => void;
    cancel?: string;
    submit: string | null;
    disabled?: boolean;
    kind: "save" | "move" | "delete";
}) {
    const action = useMutation({
        mutationFn: onSubmit,
        onSuccess: (done) => {
            if (done) {
                onClose();
            }
        },
    });
    const destructive = kind === "delete";
    const Icon = destructive ? Trash2 : kind === "move" ? Folder : Check;
    return (
        <form
            className="management-dialog-form"
            onSubmit={(event) => {
                event.preventDefault();
                if (submit && !disabled && !action.isPending) {
                    action.mutate();
                }
            }}
        >
            <div
                className={
                    destructive
                        ? "management-dialog-body unsubscribe-copy"
                        : "management-dialog-body"
                }
            >
                {children}
                {action.error && (
                    <DialogError message={errorMessage(action.error)} />
                )}
            </div>
            <div className="management-dialog-footer">
                <span />
                <div>
                    <button
                        className="secondary-button"
                        type="button"
                        disabled={action.isPending}
                        data-dialog-initial-focus={destructive || undefined}
                        onClick={onClose}
                    >
                        {cancel}
                    </button>
                    {submit && (
                        <button
                            className={
                                destructive ? "danger-button" : "primary-button"
                            }
                            type="submit"
                            disabled={action.isPending || disabled}
                        >
                            {action.isPending ? (
                                <LoaderCircle
                                    className="spin"
                                    aria-hidden="true"
                                    size={15}
                                />
                            ) : (
                                <Icon aria-hidden="true" size={15} />
                            )}
                            {submit}
                        </button>
                    )}
                </div>
            </div>
        </form>
    );
}

export function RenameFeedForm({
    feed,
    mutations,
    onClose,
    showToast,
}: {
    feed: Feed;
    mutations: LibraryMutations;
    onClose: () => void;
    showToast: (message: string) => void;
}) {
    const [title, setTitle] = useState(feed.title);
    return (
        <ActionForm
            onClose={onClose}
            kind="save"
            submit="Save name"
            disabled={!title.trim()}
            onSubmit={async () => {
                const updated = await mutations.updateFeed(feed.id, {
                    title: title.trim(),
                });
                showToast(`Renamed feed to ${updated.title}`);
                return true;
            }}
        >
            <label className="field">
                <span>Feed name</span>
                <input
                    data-dialog-initial-focus
                    required
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                />
                <small>
                    Renaming does not change the feed URL or saved articles.
                </small>
            </label>
        </ActionForm>
    );
}

export function MoveFeedForm({
    feed,
    folders,
    onMoveFeed,
    onClose,
}: {
    feed: Feed;
    folders: FolderType[];
    onMoveFeed: MoveFeed;
    onClose: () => void;
}) {
    const [folderId, setFolderId] = useState(feed.folderId);
    return (
        <ActionForm
            onClose={onClose}
            kind="move"
            submit="Save folder"
            onSubmit={() => onMoveFeed(feed, folderId)}
        >
            <div className="field">
                <span>Folder</span>
                <DropdownSelect
                    ariaLabel="Folder"
                    initialFocus
                    value={folderId === null ? "" : String(folderId)}
                    options={[
                        { value: "", label: "Top level" },
                        ...folders.map((folder) => ({
                            value: String(folder.id),
                            label: folderPathLabel(folder.id, folders),
                        })),
                    ]}
                    onChange={(value) =>
                        setFolderId(value ? Number(value) : null)
                    }
                />
                <small>
                    Choose a folder to move this feed, or choose Top level.
                </small>
            </div>
        </ActionForm>
    );
}

export function AddFeedToFolderForm({
    folder,
    feeds,
    onMoveFeed,
    onClose,
}: {
    folder: FolderType;
    feeds: Feed[];
    onMoveFeed: MoveFeed;
    onClose: () => void;
}) {
    const availableFeeds = feeds.filter((feed) => feed.folderId !== folder.id);
    const [feedId, setFeedId] = useState(availableFeeds[0]?.id);
    const selected = availableFeeds.find((feed) => feed.id === feedId);
    const empty = !availableFeeds.length;
    return (
        <ActionForm
            onClose={onClose}
            kind="move"
            submit={empty ? null : "Move to folder"}
            cancel={empty ? "Close" : "Cancel"}
            disabled={!selected}
            onSubmit={async () => !!selected && onMoveFeed(selected, folder.id)}
        >
            {empty ? (
                <div className="management-dialog-empty">
                    <CheckCircle2 aria-hidden="true" size={20} />
                    <p>Every feed is already in {folder.name}.</p>
                </div>
            ) : (
                <div className="field">
                    <span>Feed</span>
                    <DropdownSelect
                        ariaLabel="Feed"
                        initialFocus
                        required
                        value={String(selected?.id ?? "")}
                        options={availableFeeds.map((feed) => ({
                            value: String(feed.id),
                            label: feed.title,
                        }))}
                        onChange={(value) => setFeedId(Number(value))}
                    />
                    <small>
                        Saving moves the selected feed to {folder.name}.
                    </small>
                </div>
            )}
        </ActionForm>
    );
}

export function UnsubscribeForm({
    feed,
    onClose,
    onUnsubscribe,
}: {
    feed: Feed;
    onClose: () => void;
    onUnsubscribe: (feed: Feed) => Promise<boolean>;
}) {
    return (
        <ActionForm
            onClose={onClose}
            kind="delete"
            cancel="Keep feed"
            submit="Unsubscribe from feed"
            onSubmit={() => onUnsubscribe(feed)}
        >
            <p>
                Unsubscribing removes this feed and the rules that apply only to
                it. You keep your saved articles. You cannot undo this action.
            </p>
        </ActionForm>
    );
}

export function DeleteFolderForm({
    folder,
    mutations,
    onClose,
    showToast,
}: {
    folder: FolderType;
    mutations: LibraryMutations;
    onClose: () => void;
    showToast: (message: string) => void;
}) {
    return (
        <ActionForm
            onClose={onClose}
            kind="delete"
            cancel="Keep folder"
            submit="Delete folder"
            onSubmit={async () => {
                await mutations.deleteFolder(folder.id);
                showToast(`Deleted folder ${folder.name}`);
                return true;
            }}
        >
            <p>
                Deleting this folder moves its feeds and subfolders to the top
                level and deletes rules that apply only to this folder. This
                cannot be undone.
            </p>
        </ActionForm>
    );
}
