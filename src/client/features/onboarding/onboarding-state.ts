import {
    type AddFeedSourceType,
    parseFeedSourceType,
} from "../../../shared/app-routes.js";
import { storageArea, storeItem } from "../../platform/browser-storage.js";

const storageKey = (userId: string) => `feedfold:onboarding:${userId}`;

export function onboardingSource(userId: string) {
    return parseFeedSourceType(
        storageArea("sessionStorage")?.getItem(storageKey(userId)) ?? null,
    );
}

export function saveOnboardingSource(
    userId: string,
    source: AddFeedSourceType,
): void {
    storeItem(storageArea("sessionStorage"), storageKey(userId), source);
}

export function finishOnboarding(userId: string): void {
    storageArea("sessionStorage")?.removeItem(storageKey(userId));
}
