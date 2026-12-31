import type { XPostKind } from "../../../shared/x.js";

export function xPostLabel(kind: XPostKind | undefined) {
    if (kind === "reply") {
        return "Reply";
    }
    return kind === "repost" ? "Retweet" : null;
}

export function feedHost(value: string): string {
    return new URL(value).hostname.replace(/^www\./, "");
}

const dateFormatter = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
});
const relativeDateFormatter = new Intl.RelativeTimeFormat(undefined, {
    numeric: "auto",
    style: "short",
});

export function formatDate(value: string | null): string {
    return value ? dateFormatter.format(new Date(value)) : "Never";
}

export function formatRelativeDate(value: string | null): string {
    if (!value) {
        return "Never";
    }
    const seconds = (new Date(value).getTime() - Date.now()) / 1000;
    if (Math.abs(seconds) < 60) {
        return relativeDateFormatter.format(Math.round(seconds), "second");
    }
    const minutes = seconds / 60;
    if (Math.abs(minutes) < 60) {
        return relativeDateFormatter.format(Math.round(minutes), "minute");
    }
    const hours = minutes / 60;
    if (Math.abs(hours) < 24) {
        return relativeDateFormatter.format(Math.round(hours), "hour");
    }
    const days = hours / 24;
    if (Math.abs(days) < 30) {
        return relativeDateFormatter.format(Math.round(days), "day");
    }
    const months = days / 30;
    if (Math.abs(months) < 12) {
        return relativeDateFormatter.format(Math.round(months), "month");
    }
    return relativeDateFormatter.format(Math.round(months / 12), "year");
}

export function formatRefreshInterval(minutes: number): string {
    if (minutes < 60) {
        return `${minutes} minutes`;
    }
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}
