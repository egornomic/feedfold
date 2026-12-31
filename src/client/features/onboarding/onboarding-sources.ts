import type { AddFeedSourceType } from "../../../shared/app-routes.js";
import { youtubeChannelFeedUrl } from "../../../shared/youtube.js";
import { feedSourceUrl } from "../feeds/feed-source.js";

export interface Suggestion {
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

function youtubeChannel(handle: string, id: string, avatar: string) {
    return {
        feedUrl: youtubeChannelFeedUrl(id),
        siteUrl: feedSourceUrl("youtube", handle),
        iconUrl: `https://yt3.googleusercontent.com/ytc/${avatar}=s88-c-k-c0x00ffffff-no-rj`,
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

function xProfile(handle: string, avatar: string) {
    const url = feedSourceUrl("x", handle);
    return {
        feedUrl: url,
        siteUrl: url,
        iconUrl: `https://pbs.twimg.com/profile_images/${avatar}_bigger.jpg`,
    };
}

export const onboardingSources: Record<AddFeedSourceType, Source> = {
    rss: {
        label: "Website",
        addressLabel: "Website or feed URL",
        heading: "Suggested feeds",
        suggestions: [
            {
                title: "Dynomight",
                topic: "Data, science and everyday puzzles",
                feedUrl: "https://dynomight.net/feed.xml",
                siteUrl: "https://dynomight.net/",
                iconUrl: "https://dynomight.net/favicon.png",
            },
            {
                title: "Bartosz Ciechanowski",
                topic: "Interactive essays on how things work",
                feedUrl: "https://ciechanow.ski/atom.xml",
                siteUrl: "https://ciechanow.ski/",
                iconUrl: "https://ciechanow.ski/favicon.ico",
            },
            {
                title: "Schneier on Security",
                topic: "Privacy, security and public policy",
                feedUrl: "https://www.schneier.com/feed/",
                siteUrl: "https://www.schneier.com/",
                iconUrl:
                    "https://www.schneier.com/wp-content/uploads/2020/06/cropped-favicon-1-192x192.png",
            },
        ],
    },
    youtube: {
        label: "YouTube",
        addressLabel: "YouTube @handle or URL",
        heading: "Suggested channels",
        suggestions: [
            {
                title: "Baumgartner Restoration",
                topic: "Fine art conservation",
                ...youtubeChannel(
                    "BaumgartnerRestoration",
                    "UCvZe6ZCbF9xgbbbdkiodPKQ",
                    "AIdro_kURERXGW-CCCJMZvxZqvuqfifpqQgltNzRJOE-_4r5Pw",
                ),
            },
            {
                title: "Colin Furze",
                topic: "Inventions and secret tunnels",
                ...youtubeChannel(
                    "colinfurze",
                    "UCp68_FLety0O-n9QU6phsgw",
                    "AIdro_nx0_jjIdix_fYOdMrts1Qk3GsxLzurlxZecRi93qEw-js",
                ),
            },
            {
                title: "Mortismal Gaming",
                topic: "RPG reviews after 100% completion",
                ...youtubeChannel(
                    "MortismalGaming",
                    "UCEQ7KR9enYdQsB6kcMnw0NA",
                    "AIdro_n4ZPhOeF8KQ0OPuzkUdjTlnveQk9FPX0cxELz_bo6Dlrs",
                ),
            },
        ],
    },
    telegram: {
        label: "Telegram",
        addressLabel: "Telegram @handle or URL",
        heading: "Suggested Telegram channels",
        suggestions: [
            {
                title: "Circuitry Passion",
                topic: "DIY synths and vintage electronics",
                ...telegramChannel("circuitry_passion"),
            },
            {
                title: "Dagmawi Babi",
                topic: "Software and hardware experiments",
                ...telegramChannel("dagmawi_babi"),
            },
            {
                title: "GameDev Pulse",
                topic: "Indie games and developer tools",
                ...telegramChannel("GameDev"),
            },
        ],
    },
    x: {
        label: "profile",
        addressLabel: "X @handle or URL",
        heading: "Suggested X profiles",
        suggestions: [
            {
                title: "Naval Ravikant",
                topic: "@naval · Wealth and philosophy",
                ...xProfile("naval", "1256841238298292232/ycqwaMI2"),
            },
            {
                title: "Mitchell Hashimoto",
                topic: "@mitchellh · Software and open source",
                ...xProfile("mitchellh", "2082830624415698944/bRo7PB2S"),
            },
            {
                title: "John Carmack",
                topic: "@ID_AA_Carmack · Games and AI",
                ...xProfile("ID_AA_Carmack", "1560764938083352577/B1X3m4NN"),
            },
        ],
    },
};
