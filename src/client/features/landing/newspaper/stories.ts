export const stories = [
    {
        etching: "headlines",
        feature: "Filter the headlines",
        text: "Watching the match later? Hide posts with “Arsenal” in the headline. Turn the rule off after the game.",
        demoPath: "rules",
    },
    {
        etching: "subscriptions",
        feature: "Follow YouTube channels",
        text: "Paste a channel link to follow its videos, or connect YouTube to sync your subscriptions once a day.",
        demoPath: "feeds/add?type=youtube",
    },
    {
        etching: "prompt",
        feature: "Reuse an AI prompt",
        text: "For job listings, save a question like “How many days a week would I work in the office?” Ask it from the article’s AI menu.",
        demoPath: "settings/ai",
    },
    {
        etching: "translation",
        feature: "Read in another language",
        text: "Use your AI provider to translate a recipe. Switch back to the original to check the name of an ingredient.",
        demoPath: "settings/reading",
    },
    {
        etching: "video",
        feature: "Hide YouTube Shorts",
        text: "When you connect YouTube, you can leave Shorts out of your feed. Change that choice any time in Rules.",
        demoPath: "rules",
    },
    {
        etching: "ferry",
        feature: "Follow public posts on X",
        text: "Add your ferry operator’s X profile to see service updates alongside the local news.",
        demoPath: "feeds/add?type=x",
    },
    {
        etching: "summary",
        feature: "Get an AI summary",
        text: "Add your AI provider’s API key in Settings. When you ask for a summary, it appears above the article.",
        demoPath: "settings/ai",
    },
    {
        etching: "type",
        feature: "Adjust the text size",
        text: "Make the text in articles larger or smaller without changing the menus. You can preview each size in Settings.",
        demoPath: "settings",
    },
    {
        etching: "tickets",
        feature: "Read Telegram channels",
        text: "If your cinema posts showtimes on a public Telegram channel, add it to the same folder as your film reviews.",
        demoPath: "feeds/add?type=telegram",
    },
    {
        etching: "read",
        feature: "Skip the daily recap",
        text: "Set a rule to mark posts with “Daily Recap” in the title as read. You can still find them in All articles.",
        demoPath: "rules",
    },
    {
        etching: "rss",
        feature: "Follow part of a website",
        text: "Select a list of links on a public page, like a studio’s class schedule. Feedfold checks the list for new links.",
        demoPath: "feeds/add?type=rss",
    },
    {
        etching: "sponsor",
        feature: "Hide a sponsor paragraph",
        text: "Use “brought to you by” to hide sponsor paragraphs in a newsletter. “Show original” brings them back.",
        demoPath: "articles/6",
    },
] as const;
