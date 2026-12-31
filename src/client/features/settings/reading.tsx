import type {
    ArticleOrdering,
    SortDirection,
} from "../../../shared/reading-options";
import {
    directionOptions,
    orderingOptions,
} from "../../library/ordering-options";
import { DropdownCombobox, DropdownSelect } from "../../ui/dropdown";
import { ShortcutReference } from "../navigation/shortcut-help";
import type { SettingsPreferencesProps } from "./fields";
import { SettingsSection, useSettingDraft } from "./fields";

export function ReadingSettingsSection({
    settings,
    savingLanguage,
    saveSettings,
}: SettingsPreferencesProps & { savingLanguage: boolean }) {
    const [translationLanguage, setTranslationLanguage] = useSettingDraft(
        settings.translationLanguage,
    );

    function readingSwitch(
        key:
            | "groupRelatedArticles"
            | "markReadOnScroll"
            | "showYouTubeDescriptions"
            | "singleKeyShortcuts",
        label: string,
        description: string,
        accessibleName = label,
    ) {
        const checked = settings[key];
        return (
            <div className="setting-row">
                <div>
                    <strong>
                        <label htmlFor={key}>{label}</label>
                    </strong>
                    <p id={`${key}-description`}>{description}</p>
                </div>
                <button
                    id={key}
                    className={`switch ${checked ? "is-on" : ""}`}
                    type="button"
                    role="switch"
                    aria-label={accessibleName}
                    aria-describedby={`${key}-description`}
                    aria-checked={checked}
                    onClick={() => saveSettings({ [key]: !checked })}
                >
                    <span />
                </button>
            </div>
        );
    }

    return (
        <>
            <SettingsSection
                title="Reading order"
                description="You can change ordering and direction for a folder, or direction for a single feed."
            >
                <div className="setting-row">
                    <label htmlFor="feed-ordering">
                        <strong>Ordering</strong>
                        <p>
                            Chronological sorts articles by date within each
                            folder. Balanced mixes feeds. In Magazine, it also
                            considers freshness and what you’ve read. Grouped
                            previews up to two stories per feed.
                        </p>
                    </label>
                    <DropdownSelect
                        id="feed-ordering"
                        value={settings.ordering}
                        options={orderingOptions}
                        onChange={(value) =>
                            saveSettings({
                                ordering: value as ArticleOrdering,
                            })
                        }
                    />
                </div>
                <div className="setting-row">
                    <label htmlFor="article-direction">
                        <strong>Direction</strong>
                        <p>
                            Choose whether newer or older articles appear first
                            within each feed.
                        </p>
                    </label>
                    <DropdownSelect
                        id="article-direction"
                        value={settings.sortDirection}
                        options={directionOptions}
                        onChange={(value) =>
                            saveSettings({
                                sortDirection: value as SortDirection,
                            })
                        }
                    />
                </div>
                {readingSwitch(
                    "groupRelatedArticles",
                    "Group related articles",
                    "In Balanced order, keep related articles, videos, X posts, and commits together in Unread. Grouped X posts appear oldest first.",
                )}
            </SettingsSection>
            <SettingsSection
                title="Reading behavior"
                description="These choices apply to every feed and folder."
            >
                {readingSwitch(
                    "markReadOnScroll",
                    "Mark as read on scroll",
                    "In Magazine view, mark an article as read after you scroll completely past it.",
                )}
                {readingSwitch(
                    "showYouTubeDescriptions",
                    "YouTube descriptions",
                    "Show descriptions from YouTube videos and Shorts in lists and below the player.",
                    "Show YouTube descriptions",
                )}
                <div className="setting-row">
                    <label htmlFor="translation-language">
                        <strong>Translation language</strong>
                        <p>
                            Translate articles into this language with the
                            configured AI model.
                        </p>
                    </label>
                    <form
                        className="translation-language-form"
                        onSubmit={(event) => {
                            event.preventDefault();
                            const language = translationLanguage.trim();
                            if (language && !savingLanguage) {
                                event.currentTarget
                                    .querySelector("input")
                                    ?.focus();
                                saveSettings({
                                    translationLanguage: language,
                                });
                            }
                        }}
                    >
                        <DropdownCombobox
                            id="translation-language"
                            ariaLabel="Translation language"
                            value={translationLanguage}
                            suggestions={[
                                "English",
                                "Polish",
                                "German",
                                "Spanish",
                                "French",
                                "Italian",
                                "Portuguese",
                                "Ukrainian",
                            ]}
                            maxLength={80}
                            required
                            onChange={setTranslationLanguage}
                        />
                        <button
                            className="secondary-button"
                            type="submit"
                            disabled={
                                savingLanguage ||
                                !translationLanguage.trim() ||
                                translationLanguage.trim() ===
                                    settings.translationLanguage
                            }
                        >
                            Save language
                        </button>
                    </form>
                </div>
            </SettingsSection>

            <SettingsSection
                title="Keyboard"
                description="Single-key shortcuts pause while you type in a form field."
            >
                {readingSwitch(
                    "singleKeyShortcuts",
                    "Single-key shortcuts",
                    "Turn off letter and number shortcuts. Tab navigation remains available.",
                )}
                <ShortcutReference
                    compact
                    groupRelatedArticles={settings.groupRelatedArticles}
                />
            </SettingsSection>
        </>
    );
}
