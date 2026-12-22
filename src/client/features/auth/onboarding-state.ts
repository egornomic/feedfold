import type { AddFeedSourceType } from "../../../shared/app-routes.js";
import { telegramChannelName } from "../../../shared/telegram.js";
import { xFeedUrl } from "../../../shared/x.js";
import type { RuleInput } from "../../api/api-contract.js";

const storageKey = (userId: string) => `feedfold:onboarding:${userId}`;

export function onboardingSource(userId: string): AddFeedSourceType | null {
    const source = window.sessionStorage.getItem(storageKey(userId));
    return source === "rss" ||
        source === "youtube" ||
        source === "telegram" ||
        source === "x"
        ? source
        : null;
}

export function saveOnboardingSource(
    userId: string,
    source: AddFeedSourceType,
): void {
    window.sessionStorage.setItem(storageKey(userId), source);
}

export function onboardingFeedKey(url: string): string {
    const channel = telegramChannelName(url);
    if (channel) {
        return `https://t.me/${channel.toLowerCase()}`;
    }
    return xFeedUrl(url)?.toLowerCase() ?? url;
}

export function finishOnboarding(userId: string): void {
    window.sessionStorage.removeItem(storageKey(userId));
}

export const HIDE_SHORTS_RULE = {
    name: "Hide YouTube Shorts",
    conditions: [{ field: "media", pattern: "youtube short" }],
    conditionOperator: "and",
    action: "hide",
    enabled: true,
} satisfies RuleInput;
