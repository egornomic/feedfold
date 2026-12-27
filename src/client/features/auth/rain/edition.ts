export const stories = [
    {
        etching: "headlines",
        feature: "Filter headlines by keyword",
        text: "Watching the match later? Hide headlines that mention “Arsenal” so you can read the news without seeing the score.",
        demoPath: "rules",
    },
    {
        etching: "subscriptions",
        feature: "Sync your YouTube subscriptions",
        text: "Feedfold checks your YouTube subscriptions daily. Follow a cooking channel on YouTube and its videos appear next to your food blogs.",
        demoPath: "feeds/add?type=youtube",
    },
    {
        etching: "prompt",
        feature: "Create custom AI prompts",
        text: "Save a prompt once and reuse it on any article. For job ads, try “List the salary, location and days in the office.”",
        demoPath: "settings/ai",
    },
    {
        etching: "translation",
        feature: "Translate articles with AI",
        text: "Read a Spanish recipe in English without copying it into another app. You can switch back to the original at any time.",
        demoPath: "settings/reading",
    },
    {
        etching: "video",
        feature: "Hide YouTube Shorts",
        text: "Find a full repair tutorial without scrolling past dozens of Shorts. You’ll still see regular videos from the same channel.",
        demoPath: "rules",
    },
    {
        etching: "ferry",
        feature: "Follow accounts on X",
        text: "See posts from your ferry company’s public X account in Feedfold. You can check for delays without opening X.",
        demoPath: "feeds/add?type=x",
    },
    {
        etching: "summary",
        feature: "Summarize articles with AI",
        text: "Get the main points of a long article. A summary of your school newsletter can help you spot a change to the bus route.",
        demoPath: "settings/ai",
    },
    {
        etching: "type",
        feature: "Adjust article text size",
        text: "Make the text bigger so you can read a recipe from across the counter, even when your hands are covered in flour.",
        demoPath: "settings",
    },
    {
        etching: "tickets",
        feature: "Follow Telegram channels",
        text: "Follow your local cinema’s public Telegram channel to see extra screenings in the same feed as your film reviews.",
        demoPath: "feeds/add?type=telegram",
    },
    {
        etching: "read",
        feature: "Automatically mark matching articles as read",
        text: "Already read the news? Feedfold can mark posts with “Daily Recap” in the title as read. You’ll still find them in All articles.",
        demoPath: "rules",
    },
    {
        etching: "rss",
        feature: "Follow websites without RSS",
        text: "Follow a studio’s class page even if it has no RSS feed. Feedfold checks for new links so you can see new classes in your feed.",
        demoPath: "feeds/add?type=rss",
    },
    {
        etching: "sponsor",
        feature: "Hide sponsored paragraphs",
        text: "If a newsletter opens with an ad, hide paragraphs that contain “Brought to you by” and keep the rest of the issue.",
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
