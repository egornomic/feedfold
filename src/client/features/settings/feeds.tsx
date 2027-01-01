import {
    DUPLICATE_ARTICLE_WINDOW_DAYS,
    FEED_POLL_INTERVAL_MINUTES,
    MAX_FEED_POLL_INTERVAL_MINUTES,
    WEB_FEED_POLL_INTERVAL_MINUTES,
} from "../../../shared/feed-options";
import { DropdownSelect } from "../../ui/dropdown";
import { formatRefreshInterval } from "../feeds/feed-format";
import { OpmlActions } from "../feeds/opml";
import type { SettingsPreferencesProps } from "./fields";
import { SettingsSection } from "./fields";
import { YouTubeSettings } from "./youtube";

const webInterval = formatRefreshInterval(WEB_FEED_POLL_INTERVAL_MINUTES);
const shortest = formatRefreshInterval(FEED_POLL_INTERVAL_MINUTES[0]);
const longest = formatRefreshInterval(MAX_FEED_POLL_INTERVAL_MINUTES);

export function FeedSettingsSection({
    settings,
    saveSettings,
}: SettingsPreferencesProps) {
    return (
        <>
            <SettingsSection title="Refresh">
                <div className="setting-row">
                    <label htmlFor="poll-interval">
                        <strong>New feed interval</strong>
                        <p>
                            Published feeds start at this interval. Web feeds
                            start at {webInterval}. Feedfold then adjusts the
                            interval between {shortest} and {longest} based on
                            how often the feed updates.
                        </p>
                    </label>
                    <DropdownSelect
                        id="poll-interval"
                        value={settings.pollIntervalMinutes}
                        options={FEED_POLL_INTERVAL_MINUTES.map((minutes) => ({
                            value: minutes,
                            label: formatRefreshInterval(minutes),
                        }))}
                        onChange={(pollIntervalMinutes) =>
                            saveSettings({ pollIntervalMinutes })
                        }
                    />
                </div>
                <div className="setting-row">
                    <label htmlFor="duplicate-article-window">
                        <strong>Duplicate article window</strong>
                        <p>
                            Skip articles with a URL that appeared in any feed
                            during this period. For published feeds, also skip
                            articles with an exact title match.
                        </p>
                    </label>
                    <DropdownSelect
                        id="duplicate-article-window"
                        value={settings.duplicateArticleWindowDays}
                        options={DUPLICATE_ARTICLE_WINDOW_DAYS.map((days) => ({
                            value: days,
                            label:
                                days === 1 ? "Past day" : `Past ${days} days`,
                        }))}
                        onChange={(duplicateArticleWindowDays) =>
                            saveSettings({ duplicateArticleWindowDays })
                        }
                    />
                </div>
            </SettingsSection>

            <YouTubeSettings />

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
                        <OpmlActions />
                    </div>
                </div>
            </SettingsSection>
        </>
    );
}
