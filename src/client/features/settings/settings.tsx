import { useMutation } from "@tanstack/react-query";
import {
    BookOpenText,
    Palette,
    Rss,
    ShieldCheck,
    Sparkles,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { AiSettings } from "../../../shared/ai";
import type { SettingsCategory } from "../../../shared/app-routes";
import type { AppSettings } from "../../../shared/types";
import { errorMessage } from "../../api/api-contract";
import { handleTabListKeyDown, PageHeader } from "../../library/page-header";
import { settingsMutation, settingsMutationKey } from "../../library/queries";
import type { LibraryMutations } from "../../library/use-library";
import { isDesktopApp } from "../../platform/desktop";
import { AccountSettingsSection } from "./account";
import { AiConnection } from "./ai-connection";
import { AppearanceSettingsSection } from "./appearance";
import { FeedSettingsSection } from "./feeds";
import { SavingLabel, type SettingsChange } from "./fields";
import { InvitationsSection } from "./invitations";
import { PromptSettings } from "./prompts";
import { ReadingSettingsSection } from "./reading";
import { useSensitiveAction } from "./security";
import "../../ui/editor.css";
import "./settings.css";

const SETTINGS_CATEGORIES = [
    { id: "appearance", label: "Appearance", icon: Palette },
    { id: "reading", label: "Reading", icon: BookOpenText },
    { id: "feeds", label: "Feeds", icon: Rss },
    { id: "ai", label: "AI", icon: Sparkles },
    { id: "account", label: "Account", icon: ShieldCheck },
] satisfies ReadonlyArray<{
    id: SettingsCategory;
    label: string;
    icon: typeof BookOpenText;
}>;

function SettingsPage({
    userId,
    category,
    settings,
    pending,
    aiSettings,
    mutations,
    onCategory,
    onSettings,
    onAiSettings,
    showToast,
    onAccountDeleted,
}: {
    userId: string;
    category: SettingsCategory;
    settings: AppSettings;
    pending: SettingsChange[];
    aiSettings: AiSettings;
    mutations: LibraryMutations;
    onCategory: (
        category: SettingsCategory,
        historyMode?: "push" | "replace",
    ) => void;
    onSettings: (settings: AppSettings) => void;
    onAiSettings: (settings: AiSettings) => void;
    showToast: (message: string) => void;
    onAccountDeleted: () => void;
}) {
    const pageRef = useRef<HTMLDivElement>(null);
    const { runSensitive, authenticationDialog } = useSensitiveAction();
    const visibleCategories = isDesktopApp
        ? SETTINGS_CATEGORIES.filter((option) => option.id !== "account")
        : SETTINGS_CATEGORIES;

    useLayoutEffect(() => {
        const page = pageRef.current;
        page?.scrollTo({ top: 0 });
        page?.querySelector(`#settings-${category}-tab`)?.scrollIntoView({
            block: "nearest",
            inline: "nearest",
        });
    }, [category]);

    useEffect(() => {
        if (isDesktopApp && category === "account") {
            onCategory("appearance", "replace");
        }
    }, [category, onCategory]);

    const { mutate: saveSettings } = useMutation({
        ...settingsMutation,
        mutationKey: settingsMutationKey(userId),
        onSuccess(saved, change) {
            onSettings(saved);
            if (change.translationLanguage) {
                showToast("Settings saved");
            }
        },
        onError(error) {
            showToast(`Could not save settings: ${errorMessage(error)}`);
        },
    });

    return (
        <div ref={pageRef} className="management-page settings-page">
            <PageHeader
                title="Settings"
                actions={<SavingLabel saving={pending.length > 0} />}
            />

            <div className="management-tabs-shell">
                <div
                    className="management-tabs settings-tabs"
                    role="tablist"
                    aria-label="Settings categories"
                    onKeyDown={handleTabListKeyDown}
                >
                    {visibleCategories.map((option) => {
                        const Icon = option.icon;
                        const selected = category === option.id;
                        return (
                            <button
                                id={`settings-${option.id}-tab`}
                                key={option.id}
                                type="button"
                                role="tab"
                                aria-controls={`settings-${option.id}-panel`}
                                aria-selected={selected}
                                tabIndex={selected ? 0 : -1}
                                onClick={() => onCategory(option.id)}
                            >
                                <Icon aria-hidden="true" size={15} />
                                {option.label}
                            </button>
                        );
                    })}
                </div>
            </div>

            {category === "account" && !isDesktopApp ? (
                <div
                    id="settings-account-panel"
                    className="settings-category-panel"
                    role="tabpanel"
                    aria-labelledby="settings-account-tab"
                >
                    <InvitationsSection showToast={showToast} />
                    <AccountSettingsSection
                        userId={userId}
                        onAccountDeleted={onAccountDeleted}
                        showToast={showToast}
                        runSensitive={runSensitive}
                    />
                </div>
            ) : null}

            {category === "appearance" ? (
                <div
                    id="settings-appearance-panel"
                    className="settings-category-panel"
                    role="tabpanel"
                    aria-labelledby="settings-appearance-tab"
                >
                    <AppearanceSettingsSection />
                </div>
            ) : null}

            {category === "reading" ? (
                <div
                    id="settings-reading-panel"
                    className="settings-category-panel"
                    role="tabpanel"
                    aria-labelledby="settings-reading-tab"
                >
                    <ReadingSettingsSection
                        settings={settings}
                        savingLanguage={pending.some(
                            (change) => !!change.translationLanguage,
                        )}
                        saveSettings={saveSettings}
                    />
                </div>
            ) : null}

            {category === "ai" ? (
                <div
                    id="settings-ai-panel"
                    className="settings-category-panel"
                    role="tabpanel"
                    aria-labelledby="settings-ai-tab"
                >
                    <AiConnection
                        aiSettings={aiSettings}
                        onAiSettings={onAiSettings}
                        showToast={showToast}
                        runSensitive={runSensitive}
                    />
                    <PromptSettings
                        settings={settings}
                        onSettings={onSettings}
                        showToast={showToast}
                    />
                </div>
            ) : null}

            {category === "feeds" ? (
                <div
                    id="settings-feeds-panel"
                    className="settings-category-panel"
                    role="tabpanel"
                    aria-labelledby="settings-feeds-tab"
                >
                    <FeedSettingsSection
                        userId={userId}
                        settings={settings}
                        saveSettings={saveSettings}
                        mutations={mutations}
                        showToast={showToast}
                    />
                </div>
            ) : null}
            {authenticationDialog}
        </div>
    );
}

export default SettingsPage;
