import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import type { AddFeedSourceType } from "../../../shared/app-routes.js";
import { feedSourceKey } from "../../../shared/feed-identity.js";
import type { FeedChoices } from "../../../shared/feed-preview.js";
import type { Feed } from "../../../shared/types.js";
import { api } from "../../api/api.js";
import { libraryEdits } from "../../library/edits.js";
import { useLibraryOverview } from "../../library/use-library.js";
import { feedSourceUrl, publishedSubscription } from "../feeds/feed-source.js";
import { useYouTube } from "../youtube/use-youtube.js";
import type { Suggestion } from "./onboarding-sources.js";

type SetupAction =
    | { kind: "address"; address: string; choices: FeedChoices }
    | { kind: "suggestion"; item: Suggestion; choices: FeedChoices }
    | { kind: "remove"; feed: Feed }
    | { kind: "import"; file: File }
    | { kind: "youtube"; filterShorts: boolean };

export function useSetupLibrary(userId: string, source: AddFeedSourceType) {
    const { bootstrap } = useLibraryOverview();
    const client = useQueryClient();
    const edits = useMemo(() => libraryEdits(client), [client]);
    // A reader may already have skipped setup when this change reaches the server.
    const defaultRule = useMutation({
        mutationKey: ["onboarding-default-rule", userId],
        mutationFn: () => edits.createRule({ preset: "hide-shorts" }),
    });
    useEffect(() => {
        if (
            defaultRule.isIdle &&
            client.isMutating({
                mutationKey: ["onboarding-default-rule", userId],
            }) === 0
        ) {
            defaultRule.mutate();
        }
    }, [defaultRule.mutate, defaultRule.isIdle, client, userId]);
    const feeds = bootstrap.data?.feeds ?? [];
    const folders = bootstrap.data?.folders ?? [];
    const subscriptions = useMemo(
        () =>
            new Map(
                feeds
                    .filter((feed) => feed.sourceKind === "published")
                    .map((feed) => [feedSourceKey(feed.feedUrl), feed]),
            ),
        [feeds],
    );
    const { status: youtube, connect } = useYouTube(source === "youtube");

    const request = useMutation({
        async mutationFn(action: SetupAction) {
            switch (action.kind) {
                case "youtube":
                    await connect(action.filterShorts);
                    return;
                case "remove":
                    await edits.deleteFeed(action.feed.id);
                    return;
                case "import": {
                    const { imported, duplicates, failed } =
                        await edits.importOpml(action.file);
                    return {
                        message: `${imported} imported · ${duplicates} already added`,
                        failed,
                    };
                }
                case "suggestion":
                    await edits.createFeed(
                        publishedSubscription(action.item, action.choices),
                    );
                    return { added: true };
                case "address": {
                    const { address } = action;
                    const url = feedSourceUrl(source, address);
                    const result = await api.discoverFeed(url);
                    if (result.kind !== "published") {
                        throw new Error(
                            "No published feed found. Try a direct feed URL. You can set up a web feed later in the reader.",
                        );
                    }
                    const existing = subscriptions.get(
                        feedSourceKey(result.preview.feedUrl),
                    );

                    if (existing) {
                        return {
                            message: `${existing.title} is already in your feeds.`,
                        };
                    }
                    const feed = await edits.createFeed(
                        publishedSubscription(result.preview, action.choices),
                    );
                    return { added: true, message: `${feed.title} added.` };
                }
            }
        },
    });
    const setupError =
        bootstrap.error ??
        defaultRule.error ??
        (source === "youtube" ? youtube.error : null);
    const error =
        request.error ??
        setupError ??
        (source === "youtube" ? youtube.data?.error : null);

    function retry() {
        if (bootstrap.error) {
            void bootstrap.refetch();
        }
        if (youtube.error) {
            void youtube.refetch();
        }
        if (defaultRule.isError) {
            defaultRule.reset();
        }
    }
    const pending = request.isPending ? request.variables : null;
    const pendingFeed =
        pending?.kind === "remove"
            ? pending.feed
            : pending?.kind === "suggestion"
              ? pending.item
              : null;
    return {
        feeds,
        folders,
        subscriptions,
        youtube: youtube.data,
        request,
        pending,
        pendingFeedKey: pendingFeed ? feedSourceKey(pendingFeed.feedUrl) : null,
        disabled: request.isPending || !bootstrap.data,
        error,
        retry: error && error === setupError ? retry : null,
    };
}
