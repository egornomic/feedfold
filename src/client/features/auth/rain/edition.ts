// The IDs link each short piece to its full article in the local demo.
export const stories = [
    {
        id: 1,
        feature: "Filter headlines by keyword",
        source: "Reader guide",
        title: "Can you spot the second star?",
        text: "Switch to the mid-infrared view of the Southern Ring Nebula. A red star appears just to the left of the bright one.",
    },
    {
        id: 9,
        feature: "Sync your YouTube subscriptions",
        source: "Type samples",
        title: "The square root in a sheet of A4",
        text: "Fold A4 in half. Turn it sideways. The proportions stay the same. The long side is still √2 times the short one.",
    },
    {
        id: 3,
        feature: "Create custom AI prompts",
        source: "Type samples",
        title: "The answers are in the footnotes",
        text: "Drop the last four letters of “queue.” It sounds exactly the same. The other four letters are waiting their turn.",
    },
    {
        id: 8,
        feature: "Translate articles with AI",
        source: "Recipe box",
        title: "A recipe in two languages",
        text: "Shake three parts olive oil with one part lemon juice and a dab of Dijon mustard. Taste it on a leaf of lettuce.",
    },
    {
        id: 5,
        feature: "Hide YouTube Shorts",
        source: "3Blue1Brown",
        title: "Why colliding blocks compute pi",
        text: "Two blocks bounce off each other and a wall. Make one 10,000 times as heavy as the other. Count the collisions. You get 314.",
    },
    {
        id: 14,
        feature: "Follow accounts on X",
        source: "Newsletter",
        title: "Keep the quote. Lose the footer.",
        text: "“I’ve made this letter longer only because I didn’t have time to make it shorter.”  — Blaise Pascal, sixteenth letter",
    },
    {
        id: 10,
        feature: "Summarize articles with AI",
        source: "Project log",
        title: "A solar-powered server, by the numbers",
        text: "A server and router use 180 watt-hours a day. Four hours of peak sun on a 45-watt panel would cover it, before losses.",
    },
    {
        id: 12,
        feature: "Adjust article text size",
        source: "Reader guide",
        title: "How big do you like your type?",
        text: "Sphinx of black quartz, judge my vow. Seven words, all 26 letters. Try the bracket keys in the reader to change the size.",
    },
    {
        id: 16,
        feature: "Follow Telegram channels",
        source: "Code snippets",
        title: "Two requests, five seconds apart",
        text: "The second request arrives almost an hour before the first. Both times are correct. The clocks went back.",
    },
    {
        id: 15,
        feature: "Automatically mark matching articles as read",
        source: "Recipe box",
        title: "Where do read articles go?",
        text: "Save this one. Slice half a cucumber. Add rice vinegar, a pinch of sugar and a pinch of salt. Toss and wait ten minutes.",
    },
    {
        id: 7,
        feature: "Follow websites without RSS",
        source: "Project log",
        title: "Follow a page without RSS",
        text: "Paste a page address into Feedfold and select its list of posts. When a new link appears, it lands in your reader.",
    },
    {
        id: 6,
        feature: "Hide sponsored paragraphs",
        source: "Newsletter",
        title: "The missing sponsor paragraph",
        text: "An ad has vanished from this newsletter. A rule caught one phrase and hid the paragraph. Open the original to find it.",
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
