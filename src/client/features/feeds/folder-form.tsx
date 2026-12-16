import { Check, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { folderBranchIds } from "../../../shared/folder-tree";
import type { Folder } from "../../../shared/types";
import { errorMessage } from "../../api/api";
import { DropdownSelect } from "../../ui/dropdown";
import type { MotionState } from "../../ui/motion";
import { directionOptions, orderingOptions } from "../reader/ordering-options";
import type { ReaderDataMutations } from "../reader/reader-data";
import { folderPathLabel } from "./folder-hierarchy";

export function FolderForm({
    folders,
    initial,
    defaultParentId = null,
    motionState,
    mutations,
    onCancel,
    onSaved,
    showToast,
}: {
    folders: Folder[];
    initial?: Folder;
    defaultParentId?: number | null;
    motionState?: MotionState;
    mutations: ReaderDataMutations;
    onCancel: () => void;
    onSaved: (folder: Folder) => Promise<void> | void;
    showToast: (message: string) => void;
}) {
    const [name, setName] = useState(initial?.name ?? "");
    const [parentId, setParentId] = useState<number | null>(
        initial?.parentId ?? defaultParentId,
    );
    const inherited = {
        value: "",
        label: parentId === null ? "Use account default" : "Use parent folder",
    };
    const [ordering, setOrdering] = useState<Folder["ordering"]>(
        initial?.ordering ?? null,
    );
    const [sortDirection, setSortDirection] = useState<Folder["sortDirection"]>(
        initial?.sortDirection ?? null,
    );
    const [saving, setSaving] = useState(false);
    const unavailableParentIds = initial
        ? folderBranchIds(initial.id, folders)
        : new Set<number>();
    const availableParents = folders.filter(
        (folder) => !unavailableParentIds.has(folder.id),
    );

    return (
        <form
            className={`compact-form${motionState ? " add-folder-form" : ""}`}
            data-motion-state={motionState}
            inert={motionState === "closed" ? true : undefined}
            aria-busy={saving}
            onSubmit={(event) => {
                event.preventDefault();
                setSaving(true);
                const input = {
                    name: name.trim(),
                    parentId,
                    ordering,
                    sortDirection,
                };
                const save = initial
                    ? mutations.updateFolder(initial.id, input)
                    : mutations.createFolder(input);
                void save
                    .then(onSaved)
                    .catch((error) =>
                        showToast(
                            `Could not save the folder: ${errorMessage(error)}`,
                        ),
                    )
                    .finally(() => setSaving(false));
            }}
        >
            <label className="field">
                <span>Folder name</span>
                <input
                    data-dialog-initial-focus
                    required
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                />
            </label>
            <div className="field">
                <span>Parent folder</span>
                <DropdownSelect
                    ariaLabel="Parent folder"
                    value={parentId === null ? "" : String(parentId)}
                    options={[
                        { value: "", label: "No parent" },
                        ...availableParents.map((folder) => ({
                            value: String(folder.id),
                            label: folderPathLabel(folder.id, folders),
                        })),
                    ]}
                    onChange={(value) =>
                        setParentId(value ? Number(value) : null)
                    }
                />
            </div>
            <div className="field">
                <span>Feed ordering</span>
                <DropdownSelect
                    ariaLabel="Feed ordering"
                    value={ordering ?? ""}
                    options={[inherited, ...orderingOptions]}
                    onChange={(value) =>
                        setOrdering((value || null) as Folder["ordering"])
                    }
                />
            </div>
            <div className="field">
                <span>Article order</span>
                <DropdownSelect
                    ariaLabel="Article order"
                    value={sortDirection ?? ""}
                    options={[inherited, ...directionOptions]}
                    onChange={(value) =>
                        setSortDirection(
                            (value || null) as Folder["sortDirection"],
                        )
                    }
                />
            </div>
            <div className="form-actions">
                <button
                    className="secondary-button"
                    type="button"
                    onClick={onCancel}
                >
                    Cancel
                </button>
                <button
                    className="primary-button"
                    type="submit"
                    disabled={saving || !name.trim()}
                >
                    {saving ? (
                        <LoaderCircle
                            className="spin"
                            aria-hidden="true"
                            size={15}
                        />
                    ) : (
                        <Check aria-hidden="true" size={15} />
                    )}
                    {initial ? "Save folder" : "Create folder"}
                </button>
            </div>
        </form>
    );
}
