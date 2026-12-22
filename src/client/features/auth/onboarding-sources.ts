import type { AddFeedSourceType } from "../../../shared/app-routes.js";
import { feedSourceUrl } from "../feeds/feed-source.js";

interface Suggestion {
    title: string;
    topic: string;
    feedUrl: string;
    siteUrl: string;
    iconUrl: string;
}

interface Source {
    label: string;
    addressLabel: string;
    heading: string;
    suggestions: Suggestion[];
}

const nasaIcon =
    "https://www.nasa.gov/wp-content/plugins/nasa-hds-core-setup/assets/favicons/favicon-96x96.png";

function youtubeChannel(id: string) {
    return {
        feedUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${id}`,
        siteUrl: `https://www.youtube.com/channel/${id}`,
    };
}

function telegramChannel(handle: string) {
    const url = feedSourceUrl("telegram", handle);
    return {
        feedUrl: url,
        siteUrl: url,
        iconUrl: `https://t.me/i/userpic/320/${handle}.jpg`,
    };
}

function xProfile(handle: string) {
    const url = feedSourceUrl("x", handle);
    return { feedUrl: url, siteUrl: url };
}

export const onboardingSources: Record<AddFeedSourceType, Source> = {
    rss: {
        label: "Website",
        addressLabel: "Website or feed URL",
        heading: "Suggested feeds",
        suggestions: [
            {
                title: "Hacker News",
                topic: "Technology and independent projects",
                feedUrl: "https://hnrss.org/frontpage",
                siteUrl: "https://news.ycombinator.com/",
                iconUrl: "https://news.ycombinator.com/y18.svg",
            },
            {
                title: "Ars Technica",
                topic: "Science, technology and policy",
                feedUrl: "https://feeds.arstechnica.com/arstechnica/index",
                siteUrl: "https://arstechnica.com/",
                iconUrl:
                    "https://cdn.arstechnica.net/wp-content/uploads/2016/10/cropped-ars-logo-512_480-60x60.png",
            },
            {
                title: "NASA",
                topic: "Space exploration and discoveries",
                feedUrl: "https://www.nasa.gov/feed/",
                siteUrl: "https://www.nasa.gov/",
                iconUrl: nasaIcon,
            },
        ],
    },
    youtube: {
        label: "YouTube",
        addressLabel: "YouTube @handle or URL",
        heading: "Suggested channels",
        suggestions: [
            {
                title: "Veritasium",
                topic: "Science experiments and engineering",
                ...youtubeChannel("UCHnyfMqiRRG1u-2MsSQLbXA"),
                iconUrl: "https://www.veritasium.com/favicon.ico",
            },
            {
                title: "Kurzgesagt",
                topic: "Animated explanations of life and space",
                ...youtubeChannel("UCsXVk37bltHxD1rDPwtNM8Q"),
                iconUrl: "https://kurzgesagt.org/duck-favicon.png",
            },
            {
                title: "NASA",
                topic: "Rocket launches and mission updates",
                ...youtubeChannel("UCLA_DiR1FfKNvjuUpBHmylQ"),
                iconUrl: nasaIcon,
            },
        ],
    },
    telegram: {
        label: "Telegram",
        addressLabel: "Telegram @handle or URL",
        heading: "Suggested Telegram channels",
        suggestions: [
            {
                title: "Telegram News",
                topic: "@telegram · New features and updates",
                ...telegramChannel("telegram"),
            },
            {
                title: "Science",
                topic: "@science · Physics, space and technology",
                ...telegramChannel("science"),
            },
            {
                title: "Pavel Durov",
                topic: "@durov · Notes from Telegram’s founder",
                ...telegramChannel("durov"),
            },
        ],
    },
    x: {
        label: "profile",
        addressLabel: "X @handle or URL",
        heading: "Suggested X profiles",
        suggestions: [
            {
                title: "NASA",
                topic: "@NASA · Space and exploration",
                ...xProfile("NASA"),
                iconUrl: nasaIcon,
            },
            {
                title: "The Verge",
                topic: "@verge · Technology and culture",
                ...xProfile("verge"),
                iconUrl:
                    "https://www.theverge.com/static-assets/icons/favicon-96x96.png",
            },
            {
                title: "GitHub",
                topic: "@github · Open source and developer news",
                ...xProfile("github"),
                iconUrl: "https://github.com/favicon.ico",
            },
        ],
    },
};
