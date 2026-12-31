import type {
    DuplicateArticleWindowDays,
    FeedPollIntervalMinutes,
} from "../../../shared/reading-options";
import {
    DUPLICATE_ARTICLE_WINDOW_DAYS,
    FEED_POLL_INTERVAL_MINUTES,
} from "../../../shared/reading-options";
import type { LibraryMutations } from "../../library/use-library";
import { DropdownSelect } from "../../ui/dropdown";
import { formatRefreshInterval } from "../feeds/feed-format";
import { ExportOpmlLink, ImportOpmlButton } from "../feeds/opml";
import type { SettingsPreferencesProps } from "./fields";
import { SettingsSection } from "./fields";
import { YouTubeSettings } from "./youtube";

export function FeedSettingsSection({
    userId,
    settings,
    saveSettings,
    mutations,
    showToast,
}: SettingsPreferencesProps & {
    userId: string;
    mutations: LibraryMutations;
    showToast: (message: string) => void;
}) {
    return (
        <>
            <SettingsSection title="Refresh">
                <div className="setting-row">
                    <label htmlFor="poll-interval">
                        <strong>New feed interval</strong>
                        <p>
                            Published feeds start here, then adapt between 5
                            minutes and 12 hours based on their usual time
                            between posts.
                        </p>
                    </label>
                    <DropdownSelect
                        id="poll-interval"
                        value={String(settings.pollIntervalMinutes)}
                        options={FEED_POLL_INTERVAL_MINUTES.map((minutes) => ({
                            value: String(minutes),
                            label: formatRefreshInterval(minutes),
                        }))}
                        onChange={(value) =>
                            saveSettings({
                                pollIntervalMinutes: Number(
                                    value,
                                ) as FeedPollIntervalMinutes,
                            })
                        }
                    />
                </div>
                <div className="setting-row">
                    <label htmlFor="duplicate-article-window">
                        <strong>Duplicate article window</strong>
                        <p>
                            Skip a new article when its exact URL or exact title
                            appeared in any feed during this period.
                        </p>
                    </label>
                    <DropdownSelect
                        id="duplicate-article-window"
                        value={String(settings.duplicateArticleWindowDays)}
                        options={DUPLICATE_ARTICLE_WINDOW_DAYS.map((days) => ({
                            value: String(days),
                            label:
                                days === 1 ? "Past day" : `Past ${days} days`,
                        }))}
                        onChange={(value) =>
                            saveSettings({
                                duplicateArticleWindowDays: Number(
                                    value,
                                ) as DuplicateArticleWindowDays,
                            })
                        }
                    />
                </div>
            </SettingsSection>

            <YouTubeSettings userId={userId} />

            <SettingsSection title="Subscriptions">
                <div className="setting-row">
                    <div>
                        <strong>Import or export OPML</strong>
                        <p>
                            Move feeds and folders between readers. Import skips
                            feeds you already follow.
                        </p>
                    </div>
                    <div className="settings-actions">
                        <ImportOpmlButton
                            mutations={mutations}
                            showToast={showToast}
                        />
                        <ExportOpmlLink />
                    </div>
                </div>
            </SettingsSection>
        </>
    );
}
