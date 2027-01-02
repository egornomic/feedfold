import { Check, Minus, Monitor, Moon, Plus, Sun } from "lucide-react";
import { ARTICLE_FONT_MAX, ARTICLE_FONT_MIN } from "../../session/preferences";
import { useReaderPreferences } from "../../session/provider";
import { COLOR_PALETTES } from "../../ui/color-palettes";
import { Kbd } from "../../ui/controls";
import { readerShortcuts } from "../navigation/shortcuts";
import { SettingsSection } from "./fields";

export function AppearanceSettingsSection({
    singleKeyShortcuts,
}: {
    singleKeyShortcuts: boolean;
}) {
    const theme = useReaderPreferences((state) => state.theme);
    const colorPalettes = useReaderPreferences((state) => state.colorPalettes);
    const showUnreadCounts = useReaderPreferences(
        (state) => state.showUnreadCounts,
    );
    const setShowUnreadCounts = useReaderPreferences(
        (state) => state.setShowUnreadCounts,
    );
    const fontSize = useReaderPreferences((state) => state.articleFontSize);
    const onTheme = useReaderPreferences((state) => state.setTheme);
    const onColorPalette = useReaderPreferences(
        (state) => state.setColorPalette,
    );
    const onFontSize = useReaderPreferences(
        (state) => state.setArticleFontSize,
    );

    return (
        <>
            <SettingsSection
                title="Theme"
                description="These choices apply to this account in this browser."
            >
                <div className="setting-row">
                    <div>
                        <strong>Mode</strong>
                        <p>
                            Auto switches between your light and dark themes
                            with your device.
                        </p>
                    </div>
                    <div className="segmented-control theme-options">
                        <button
                            type="button"
                            aria-pressed={theme === "auto"}
                            onClick={() => onTheme("auto")}
                        >
                            <Monitor aria-hidden="true" size={17} />
                            Auto
                        </button>
                        <button
                            type="button"
                            aria-pressed={theme === "dark"}
                            onClick={() => onTheme("dark")}
                        >
                            <Moon aria-hidden="true" size={17} />
                            Dark
                        </button>
                        <button
                            type="button"
                            aria-pressed={theme === "light"}
                            onClick={() => onTheme("light")}
                        >
                            <Sun aria-hidden="true" size={17} />
                            Light
                        </button>
                    </div>
                </div>
                {(["light", "dark"] as const).map((mode) => (
                    <div className="setting-row" key={mode}>
                        <div>
                            <strong id={`color-palette-${mode}-label`}>
                                {mode === "light"
                                    ? "Light theme"
                                    : "Dark theme"}
                            </strong>
                            <p>
                                {mode === "light"
                                    ? "Used in Light mode and when your device is light."
                                    : "Used in Dark mode and when your device is dark."}
                            </p>
                        </div>
                        <div
                            className="color-palette-options"
                            role="radiogroup"
                            aria-labelledby={`color-palette-${mode}-label`}
                        >
                            {COLOR_PALETTES.map((palette) => (
                                <label
                                    className="color-palette-option"
                                    key={palette.id}
                                >
                                    <input
                                        type="radio"
                                        name={`color-palette-${mode}`}
                                        value={palette.id}
                                        checked={
                                            colorPalettes[mode] === palette.id
                                        }
                                        onChange={() =>
                                            onColorPalette(mode, palette.id)
                                        }
                                        aria-label={palette.name}
                                    />
                                    <span
                                        className="color-palette-preview"
                                        data-palette={palette.id}
                                        data-theme={mode}
                                        aria-hidden="true"
                                    >
                                        <span className="color-palette-preview-sidebar">
                                            <i />
                                            <i />
                                            <i />
                                        </span>
                                        <span className="color-palette-preview-page">
                                            <i />
                                            <i />
                                            <i />
                                        </span>
                                    </span>
                                    <span className="color-palette-name">
                                        {palette.name}
                                        <Check size={14} aria-hidden="true" />
                                    </span>
                                </label>
                            ))}
                        </div>
                    </div>
                ))}
            </SettingsSection>
            <SettingsSection title="Articles">
                <div className="setting-row">
                    <div>
                        <strong id="unread-counts-label">
                            Show unread counts
                        </strong>
                        <p id="unread-counts-help">
                            Turn this off to hide counts. A dot in the sidebar
                            shows where you have unread articles.
                        </p>
                    </div>
                    <button
                        className={`switch ${showUnreadCounts ? "is-on" : ""}`}
                        type="button"
                        role="switch"
                        aria-labelledby="unread-counts-label"
                        aria-describedby="unread-counts-help"
                        aria-checked={showUnreadCounts}
                        onClick={() => setShowUnreadCounts(!showUnreadCounts)}
                    >
                        <span />
                    </button>
                </div>
                <div className="setting-row article-size-setting">
                    <strong id="article-size-label">Article text size</strong>
                    <div className="font-stepper">
                        <button
                            type="button"
                            disabled={fontSize <= ARTICLE_FONT_MIN}
                            onClick={() => onFontSize((current) => current - 1)}
                            aria-label="Decrease article text size"
                        >
                            <Minus aria-hidden="true" size={16} />
                            {singleKeyShortcuts && (
                                <Kbd>{readerShortcuts.smaller}</Kbd>
                            )}
                        </button>
                        <output aria-labelledby="article-size-label">
                            {fontSize}px
                        </output>
                        <button
                            type="button"
                            disabled={fontSize >= ARTICLE_FONT_MAX}
                            onClick={() => onFontSize((current) => current + 1)}
                            aria-label="Increase article text size"
                        >
                            <Plus aria-hidden="true" size={16} />
                            {singleKeyShortcuts && (
                                <Kbd>{readerShortcuts.larger}</Kbd>
                            )}
                        </button>
                    </div>
                    <p className="article-size-preview">
                        This is how text looks when you open an article.
                    </p>
                </div>
            </SettingsSection>
        </>
    );
}
