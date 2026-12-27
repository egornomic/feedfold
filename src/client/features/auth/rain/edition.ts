export const stories = [
    {
        etching: 1,
        feature: "Filter headlines by keyword",
        section: "Rules",
        text: "In Rules, add a rule where Title contains “spoiler” and choose Hide matches. You can review those posts in Hidden articles.",
        demoPath: "rules",
    },
    {
        etching: 9,
        feature: "Sync your YouTube subscriptions",
        section: "YouTube",
        text: "In Settings, open Feeds and choose Connect YouTube. Feedfold imports your channels and checks for subscription changes daily.",
        demoPath: "feeds/add?type=youtube",
    },
    {
        etching: 3,
        feature: "Create custom AI prompts",
        section: "AI settings",
        text: "In AI settings, save “List every deadline” as a prompt named Dates. Choose Dates from an article’s AI menu to run it.",
        demoPath: "settings/ai",
    },
    {
        etching: 8,
        feature: "Translate articles with AI",
        section: "Reading",
        text: "Add your API key in AI settings. Set the translation language under Reading. Press T to translate an article and T again to switch back.",
        demoPath: "settings/reading",
    },
    {
        etching: 5,
        feature: "Hide YouTube Shorts",
        section: "YouTube",
        text: "Choose Hide Shorts when you connect YouTube. Or add a rule where Media type contains “short” and choose Hide matches.",
        demoPath: "rules",
    },
    {
        etching: 14,
        feature: "Follow accounts on X",
        section: "Add feed",
        text: "In Add feed, choose X profile. Enter a public account’s @handle, preview its posts and choose Add X feed to follow it.",
        demoPath: "feeds/add?type=x",
    },
    {
        etching: 10,
        feature: "Summarize articles with AI",
        section: "Reading",
        text: "In AI settings, choose a provider and add your API key. Open an article and press M or choose Summarize from the AI menu.",
        demoPath: "settings/ai",
    },
    {
        etching: 12,
        feature: "Adjust article text size",
        section: "Appearance",
        text: "While reading, press ] for larger text or [ for smaller text. You can also preview the size in Settings under Appearance.",
        demoPath: "settings",
    },
    {
        etching: 16,
        feature: "Follow Telegram channels",
        section: "Add feed",
        text: "In Add feed, choose Telegram channel. Paste a public channel’s link and preview its posts. Choose Add Telegram feed to follow it.",
        demoPath: "feeds/add?type=telegram",
    },
    {
        etching: 15,
        feature: "Automatically mark matching articles as read",
        section: "Rules",
        text: "In Rules, add a rule where Title contains “daily recap”. Choose Mark as read. Recaps skip Unread but stay in All articles.",
        demoPath: "rules",
    },
    {
        etching: 7,
        feature: "Follow websites without RSS",
        section: "Add feed",
        text: "In Add feed, enter a page address. If there’s no feed, choose Set up web feed. Pick a list and Feedfold checks it for new links.",
        demoPath: "feeds/add?type=rss",
    },
    {
        etching: 6,
        feature: "Hide sponsored paragraphs",
        section: "Rules",
        text: "Add a Hide from article rule for “brought to you by”. Choose Paragraph to hide just that passage. Show original brings it back.",
        demoPath: "articles/6",
    },
] as const;

export const interruptions = [
    "BREAKING NEWS",
    "You won't believe what happened next",
    "Sponsored by",
    "Subscribe to continue",
    "47 unread notifications",
    "Recommended for you",
    "This thread is going viral",
    "Accept all cookies",
    "In case you missed it",
    "Watch until the end",
    "404",
    "Just checking in",
    "Enable push notifications",
    "Your free trial ended yesterday",
    "This site wants your location",
    "Only 2 left!",
    "Skip ad in 5",
    "People also bought",
    "We noticed you left",
    "Are you still watching?",
    "No thanks, I hate saving money",
    "Sign in to see more",
    "LIVE",
    "One weird trick",
    "99+",
    "Please rate this pop-up",
    "Trending near you",
    "Last chance. Again.",
    "Allow us to interrupt?",
    "Part 1 of 37",
    "Sent from my fridge",
    "Turn off your ad blocker",
    "Promoted",
    "Click here to unsubscribe",
    "Just one more step",
    "Manage 873 partners",
    "DON’T SCROLL",
    "New message from yourself",
    "We value your privacy",
    "Refresh to see 82 new posts",
    "Congratulations, visitor #1,000,000",
    "Your cart misses you",
    "Autoplay in 3",
    "One last reminder",
    "Your screen time is up",
    "Wait! Before you go…",
    "Watch ad 1 of 2",
    "Agree and proceed",
];

export type Edition = {
    page: number | null;
    read: readonly number[];
    finished: boolean;
};

export const cover: Edition = { page: null, read: [], finished: false };

export function unreadPages(edition: Edition) {
    return stories
        .map((_, index) => index)
        .filter((index) => !edition.read.includes(index));
}

export function openStory(edition: Edition, page: number): Edition {
    const read = edition.read.includes(page)
        ? edition.read
        : [...edition.read, page];
    return { read, page, finished: false };
}

export function turnPage(
    edition: Edition,
    action: "close" | "previous" | "next",
): Edition {
    const { page, read, finished } = edition;
    if (finished) {
        return cover;
    }
    if (page === null) {
        return openStory(edition, unreadPages(edition)[0] ?? 0);
    }
    if (action !== "previous" && read.length === stories.length) {
        return { page: null, read, finished: true };
    }
    if (action === "close") {
        return { ...edition, page: null };
    }
    const offset = action === "previous" ? -1 : 1;
    return openStory(
        edition,
        (page + offset + stories.length) % stories.length,
    );
}

// The two outer leaves are the covers. The other six follow the reader's
// discovery order, then any unread pages needed to fill one sheet.
export function pocketPages(edition: Edition) {
    return [...edition.read, ...unreadPages(edition)].slice(0, 6);
}
