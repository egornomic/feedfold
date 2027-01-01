export const WEB_FEED_MESSAGES = {
    select: "feedfold:web-feed-select",
    highlight: "feedfold:web-feed-highlight",
} as const;

export function parseWebFeedSelectionMessage(
    value: unknown,
    messageToken: string,
    candidateIds: ReadonlySet<string>,
) {
    if (!value || typeof value !== "object") {
        return null;
    }

    const message = value as Record<string, unknown>;
    if (
        message.type !== WEB_FEED_MESSAGES.select ||
        message.messageToken !== messageToken
    ) {
        return null;
    }

    const { candidateId } = message;
    if (
        candidateId === null ||
        (typeof candidateId === "string" && candidateIds.has(candidateId))
    ) {
        return { candidateId };
    }
    return null;
}

export function webFeedHighlightMessage(
    messageToken: string,
    candidateId: string | null,
) {
    return {
        type: WEB_FEED_MESSAGES.highlight,
        messageToken,
        candidateId,
    };
}
