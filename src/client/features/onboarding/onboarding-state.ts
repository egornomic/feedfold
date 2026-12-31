import type { RuleInput } from "../../../shared/api/inputs.js";
import {
    type AddFeedSourceType,
    parseFeedSourceType,
} from "../../../shared/app-routes.js";

const storageKey = (userId: string) => `feedfold:onboarding:${userId}`;

export function onboardingSource(userId: string) {
    return parseFeedSourceType(
        window.sessionStorage.getItem(storageKey(userId)),
    );
}

export function saveOnboardingSource(
    userId: string,
    source: AddFeedSourceType,
): void {
    window.sessionStorage.setItem(storageKey(userId), source);
}

export function finishOnboarding(userId: string): void {
    window.sessionStorage.removeItem(storageKey(userId));
}

export const HIDE_SHORTS_RULE = {
    shortsDefault: true,
    name: "Hide YouTube Shorts",
    conditions: [{ field: "media", pattern: "youtube short" }],
    conditionOperator: "and",
    action: "hide",
    enabled: true,
} satisfies RuleInput;
