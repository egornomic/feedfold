import { useMutation } from "@tanstack/react-query";
import {
    Check,
    CheckCircle2,
    Folder,
    LoaderCircle,
    Trash2,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import type { FolderInput } from "../../../shared/api/inputs";
import {
    MAX_FEED_TITLE_LENGTH,
    MAX_FOLDER_NAME_LENGTH,
} from "../../../shared/feed-options";
import { folderBranchIds } from "../../../shared/folder-tree";
import type {
    BootstrapData,
    Feed,
    Folder as FolderType,
} from "../../../shared/types";
import { useLibraryEdits } from "../../library/edits";
import { folderOptions } from "../../library/folders";
import { inheritedOrderOptions } from "../../library/ordering-options";
import { DialogError } from "../../ui/dialog";
import { DropdownSelect } from "../../ui/dropdown";
import { errorMessage } from "../../ui/error-message.js";
import { useMoveFeed } from "./move-feed";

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
    onSubmit: () => Promise<void>;
    onClose: () => void;
    cancel?: string;
    submit: string | null;
    disabled?: boolean;
    kind: "save" | "move" | "delete";
}) {
    const action = useMutation({
        mutationFn: onSubmit,
        onSuccess: onClose,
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
    onClose,
}: {
    feed: Feed;
    onClose: () => void;
}) {
    const edits = useLibraryEdits();
    const [draft, setDraft] = useState<string>();
    const title = draft ?? feed.title;
    return (
        <ActionForm
            onClose={onClose}
            kind="save"
            submit="Save name"
            disabled={!title.trim() || title.trim() === feed.title}
            onSubmit={async () => {
                const updated = await edits.updateFeed(feed.id, {
                    title: title.trim(),
                });
                toast(`Renamed feed to ${updated.title}`);
            }}
        >
            <label className="field">
                <span>Feed name</span>
                <input
                    data-dialog-initial-focus
                    required
                    value={title}
                    maxLength={MAX_FEED_TITLE_LENGTH}
                    onChange={(event) => setDraft(event.target.value)}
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
    onClose,
}: {
    feed: Feed;
    folders: FolderType[];
    onClose: () => void;
}) {
    const moveFeed = useMoveFeed();
    const [destination, setDestination] = useState<number | null>();
    const options = folderOptions(folders, "Top level");
    const folderId =
        destination !== undefined &&
        options.some(({ value }) => value === destination)
            ? destination
            : feed.folderId;
    return (
        <ActionForm
            onClose={onClose}
            kind="move"
            submit="Save folder"
            disabled={folderId === feed.folderId}
            onSubmit={() => moveFeed(feed, folderId)}
        >
            <div className="field">
                <span>Folder</span>
                <DropdownSelect
                    ariaLabel="Folder"
                    initialFocus
                    value={folderId}
                    options={options}
                    onChange={setDestination}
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
    onClose,
}: {
    folder: FolderType;
    feeds: Feed[];
    onClose: () => void;
}) {
    const moveFeed = useMoveFeed();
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
            onSubmit={async () => {
                if (selected) {
                    await moveFeed(selected, folder.id);
                }
            }}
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
                        value={selected?.id ?? null}
                        options={availableFeeds.map((feed) => ({
                            value: feed.id,
                            label: feed.title,
                        }))}
                        onChange={setFeedId}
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
    onUnsubscribed,
}: {
    feed: Feed;
    onClose: () => void;
    onUnsubscribed: (feedId: number) => void;
}) {
    const edits = useLibraryEdits();
    return (
        <ActionForm
            onClose={onClose}
            kind="delete"
            cancel="Keep feed"
            submit="Unsubscribe from feed"
            onSubmit={async () => {
                await edits.deleteFeed(feed.id);
                toast(`Unsubscribed from ${feed.title}`);
                onUnsubscribed(feed.id);
            }}
        >
            <p>
                Unsubscribing removes this feed and the rules that apply only to
                it. You keep your saved articles. You cannot undo this action.
            </p>
        </ActionForm>
    );
}

export function FolderForm({
    bootstrap,
    initial,
    defaultParentId,
    onClose,
}: {
    bootstrap: BootstrapData;
    initial?: FolderType;
    defaultParentId?: number;
    onClose: () => void;
}) {
    const edits = useLibraryEdits();
    const { folders } = bootstrap;
    const [changes, setChanges] = useState<Partial<FolderInput>>({});
    const { name, parentId, ordering, sortDirection } = {
        name: "",
        parentId: defaultParentId ?? null,
        ...initial,
        ...changes,
    };
    const options = inheritedOrderOptions(bootstrap, parentId, "folder");
    const unavailableParentIds = initial
        ? folderBranchIds(initial.id, folders)
        : undefined;
    const unchanged =
        initial !== undefined &&
        initial.name === name.trim() &&
        initial.parentId === parentId &&
        initial.ordering === ordering &&
        initial.sortDirection === sortDirection;
    return (
        <ActionForm
            onClose={onClose}
            kind="save"
            submit={initial ? "Save folder" : "Create folder"}
            disabled={!name.trim() || unchanged}
            onSubmit={async () => {
                const saved = initial
                    ? await edits.updateFolder(
                          initial.id,
                          changes.name === undefined
                              ? changes
                              : { ...changes, name: name.trim() },
                      )
                    : await edits.createFolder({
                          ...changes,
                          name: name.trim(),
                          parentId,
                      });
                toast(`${initial ? "Saved" : "Created"} ${saved.name}`);
            }}
        >
            <label className="field">
                <span>Folder name</span>
                <input
                    data-dialog-initial-focus
                    required
                    value={name}
                    maxLength={MAX_FOLDER_NAME_LENGTH}
                    onChange={(event) =>
                        setChanges({ ...changes, name: event.target.value })
                    }
                />
            </label>
            <div className="field">
                <span>Parent folder</span>
                <DropdownSelect
                    ariaLabel="Parent folder"
                    value={parentId}
                    options={folderOptions(
                        folders,
                        "No parent",
                        unavailableParentIds,
                    )}
                    onChange={(parentId) =>
                        setChanges({ ...changes, parentId })
                    }
                />
            </div>
            <div className="field">
                <span>Ordering</span>
                <DropdownSelect
                    ariaLabel="Ordering"
                    value={ordering ?? null}
                    options={options.ordering}
                    onChange={(ordering) =>
                        setChanges({ ...changes, ordering })
                    }
                />
            </div>
            <div className="field">
                <span>Direction</span>
                <DropdownSelect
                    ariaLabel="Direction"
                    value={sortDirection ?? null}
                    options={options.direction}
                    onChange={(sortDirection) =>
                        setChanges({ ...changes, sortDirection })
                    }
                />
            </div>
        </ActionForm>
    );
}

export function DeleteFolderForm({
    folder,
    onClose,
}: {
    folder: FolderType;
    onClose: () => void;
}) {
    const edits = useLibraryEdits();
    return (
        <ActionForm
            onClose={onClose}
            kind="delete"
            cancel="Keep folder"
            submit="Delete folder"
            onSubmit={async () => {
                await edits.deleteFolder(folder.id);
                toast(`Deleted folder ${folder.name}`);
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
