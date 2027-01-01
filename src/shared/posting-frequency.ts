export const POSTING_GAP_LIMIT = 10;

export function recentPostTimes(
    postedAt: readonly string[],
    completedAt: string,
) {
    const completed = Date.parse(completedAt);
    return [...new Set(postedAt.map((timestamp) => Date.parse(timestamp)))]
        .filter((timestamp) => timestamp <= completed)
        .sort((left, right) => right - left)
        .slice(0, POSTING_GAP_LIMIT + 1);
}

function milliseconds(time: number | string) {
    return typeof time === "number" ? time : Date.parse(time);
}

export function averagePostingGap(
    times: readonly number[] | readonly string[],
) {
    const latest = times[0];
    const oldest = times.at(-1);
    return latest === undefined || oldest === undefined || times.length < 2
        ? 0
        : (milliseconds(latest) - milliseconds(oldest)) / (times.length - 1);
}
