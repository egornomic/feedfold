import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { toast } from "sonner";
import type { BootstrapData, Feed } from "../../../shared/types";
import { errorMessage } from "../../api/api-contract";
import { folderTree } from "../../library/folders";
import { readerKeys } from "../../library/queries";
import type { LibraryMutations } from "../../library/use-library";

export function useMoveFeed(updateFeed: LibraryMutations["updateFeed"]) {
    const client = useQueryClient();
    return useCallback(
        async (feed: Feed, folderId: number | null) => {
            try {
                await updateFeed(feed.id, { folderId });
            } catch (error) {
                throw new Error(
                    `Could not move ${feed.title}: ${errorMessage(error)}`,
                    { cause: error },
                );
            }
            const library = client.getQueryData<BootstrapData>(
                readerKeys.bootstrap,
            );
            const destination = folderTree(library?.folders ?? []).label(
                folderId,
            );
            toast(`Moved ${feed.title} to ${destination}`);
        },
        [client, updateFeed],
    );
}

export type MoveFeed = ReturnType<typeof useMoveFeed>;
