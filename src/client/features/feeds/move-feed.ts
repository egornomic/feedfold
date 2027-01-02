import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { toast } from "sonner";
import type { BootstrapData, Feed } from "../../../shared/types";
import { readerKeys } from "../../library/cache";
import { useLibraryEdits } from "../../library/edits";
import { folderTree } from "../../library/folders";
import { errorMessage } from "../../ui/error-message.js";

export function useMoveFeed() {
    const { updateFeed } = useLibraryEdits();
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
