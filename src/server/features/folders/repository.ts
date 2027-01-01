import assert from "node:assert/strict";
import type Sqlite from "better-sqlite3";
import type { FolderInput } from "../../../shared/api/inputs.js";
import {
    changedFolderScopes,
    validFolderParent,
} from "../../../shared/folder-tree.js";
import type { Folder } from "../../../shared/types.js";
import { InvalidRequestError } from "../../errors.js";
import { unreadInFolder } from "../../queries/counts.js";
import { now, writeTransaction } from "../../sqlite.js";
import type { RuleMatches } from "../rules/matches.js";

type FolderDetails = Omit<Folder, "unreadCount">;
const folderColumns =
    "id, parent_id AS parentId, name, position, ordering, sort_direction AS sortDirection";

export class FolderRepository {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly matches: RuleMatches,
    ) {}

    listFolders(userId: number, counts: ReadonlyMap<number, number>): Folder[] {
        const details = this.sqlite
            .prepare(`SELECT ${folderColumns} FROM folders WHERE user_id = ?`)
            .all(userId) as FolderDetails[];
        const folders = details.map((folder) => ({
            ...folder,
            unreadCount: counts.get(folder.id) ?? 0,
        }));
        return folders.sort(
            (left, right) =>
                left.name.localeCompare(right.name, undefined, {
                    numeric: true,
                    sensitivity: "base",
                }) || left.position - right.position,
        );
    }

    getFolder(userId: number, id: number): Folder | null {
        const folder = this.getFolderDetails(userId, id);
        if (!folder) {
            return null;
        }
        const unreadCount = unreadInFolder(this.sqlite, userId, id);
        return { ...folder, unreadCount };
    }

    private getFolderDetails(
        userId: number,
        id: number,
    ): FolderDetails | undefined {
        return this.sqlite
            .prepare(
                `SELECT ${folderColumns} FROM folders WHERE user_id = ? AND id = ?`,
            )
            .get(userId, id) as FolderDetails | undefined;
    }

    findRootFolderId(userId: number, name: string): number | undefined {
        return this.sqlite
            .prepare(
                `SELECT id FROM folders WHERE user_id = ? AND name = ? AND parent_id IS NULL
         ORDER BY position, id LIMIT 1`,
            )
            .pluck()
            .get(userId, name) as number | undefined;
    }

    assertFolderExists(
        userId: number,
        folderId: number | null | undefined,
    ): void {
        if (
            folderId !== null &&
            folderId !== undefined &&
            !this.getFolderDetails(userId, folderId)
        ) {
            throw new InvalidRequestError(
                "That feed or folder no longer exists. Reload and try again.",
            );
        }
    }

    createFolder(userId: number, input: FolderInput): Folder {
        this.assertFolderExists(userId, input.parentId);
        const timestamp = now();
        const result = this.sqlite
            .prepare(
                `INSERT INTO folders (
           user_id, name, parent_id, position, ordering, sort_direction, created_at, updated_at
         ) VALUES (
           ?, ?, ?, COALESCE(?, (
             SELECT COALESCE(MAX(position), -1) + 1 FROM folders WHERE user_id = ?
           )), ?, ?, ?, ?
         )`,
            )
            .run(
                userId,
                input.name,
                input.parentId ?? null,
                input.position ?? null,
                userId,
                input.ordering ?? null,
                input.sortDirection ?? null,
                timestamp,
                timestamp,
            );
        const folder = this.getFolder(userId, Number(result.lastInsertRowid));
        assert(folder, "The new folder is missing");
        return folder;
    }

    updateFolder(
        userId: number,
        id: number,
        input: Partial<FolderInput>,
    ): Folder | null {
        return writeTransaction(this.sqlite, () => {
            const existing = this.getFolderDetails(userId, id);
            if (!existing) {
                return null;
            }
            this.saveFolder(userId, existing, input);
            if (
                input.parentId !== undefined &&
                input.parentId !== existing.parentId
            ) {
                this.updateRuleScopes(
                    userId,
                    existing.parentId,
                    input.parentId,
                );
            }
            return this.getFolder(userId, id);
        });
    }

    private saveFolder(
        userId: number,
        existing: FolderDetails,
        input: Partial<FolderInput>,
    ): void {
        const { id } = existing;
        this.assertFolderExists(userId, input.parentId);
        if (
            input.parentId !== undefined &&
            !validFolderParent(id, input.parentId, this.folderTree(userId))
        ) {
            throw new InvalidRequestError(
                "Choose a parent outside this folder.",
            );
        }
        this.sqlite
            .prepare(
                `UPDATE folders
         SET name = ?, parent_id = ?, position = ?, ordering = ?, sort_direction = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
            )
            .run(
                input.name ?? existing.name,
                input.parentId === undefined
                    ? existing.parentId
                    : input.parentId,
                input.position ?? existing.position,
                input.ordering === undefined
                    ? existing.ordering
                    : input.ordering,
                input.sortDirection === undefined
                    ? existing.sortDirection
                    : input.sortDirection,
                now(),
                id,
                userId,
            );
    }

    deleteFolder(userId: number, id: number): boolean {
        return writeTransaction(this.sqlite, () => {
            const deleted = this.sqlite
                .prepare<[number, number], { parentId: number | null }>(
                    "DELETE FROM folders WHERE id = ? AND user_id = ? RETURNING parent_id AS parentId",
                )
                .get(id, userId);
            if (!deleted) {
                return false;
            }
            // Direct rules are removed by the foreign key. Children return to the root.
            if (deleted.parentId !== null) {
                this.updateRuleScopes(userId, deleted.parentId, null);
            }
            return true;
        });
    }

    updateRuleScopes(
        userId: number,
        before: number | null,
        after: number | null,
        feedId?: number,
    ) {
        const { entered, left } = changedFolderScopes(
            before,
            after,
            this.folderTree(userId),
        );
        this.matches.updateFolderRules(userId, [...entered, ...left], feedId);
    }

    folderTree(
        userId: number,
    ): Array<{ id: number; name: string; parentId: number | null }> {
        return this.sqlite
            .prepare(
                `SELECT id, name, parent_id AS parentId
         FROM folders WHERE user_id = ? ORDER BY position, name COLLATE NOCASE`,
            )
            .all(userId) as Array<{
            id: number;
            name: string;
            parentId: number | null;
        }>;
    }
}
