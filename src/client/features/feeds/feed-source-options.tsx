import { Rss, Send, SquarePlay } from "lucide-react";
import type { SVGProps } from "react";
import { feedSourceTypes } from "../../../shared/app-routes";

function XLogo({
    size = 16,
    ...props
}: SVGProps<SVGSVGElement> & { size?: number }) {
    return (
        <svg
            {...props}
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="currentColor"
        >
            <title>X</title>
            <path
                d={
                    "M18.244 2.25h3.308l-7.227 8.26 8.502 " +
                    "11.24H16.17l-5.214-6.817L4.99 " +
                    "21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 " +
                    "6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"
                }
            />
        </svg>
    );
}

export const feedSources = {
    rss: {
        label: "Website or feed",
        description: "Follow updates from a website or a direct feed address.",
        detail: "RSS, Atom, or JSON Feed",
        recommended: true,
        icon: Rss,
        addressLabel: "Website or feed address",
        heading: "Which website or feed do you want to follow?",
        placeholder: "gwern.net/blog",
        help: "Enter a website or feed address. No need to include https://.",
        action: "Find feed",
        loading: "Finding the published feed",
        loadingDescription:
            "Checking the website for a published feed and loading its latest entries.",
        add: "Add feed",
    },
    youtube: {
        label: "YouTube channel",
        description: "Follow one channel without signing in to YouTube.",
        detail: "Channel videos",
        recommended: false,
        icon: SquarePlay,
        addressLabel: "YouTube channel handle or URL",
        heading: "Which YouTube channel?",
        placeholder: "@kurzgesagt",
        help: "Paste a channel URL or enter the handle with or without @.",
        action: "Preview channel",
        loading: "Loading channel",
        loadingDescription: "Loading the channel's feed and its latest videos.",
        add: "Add YouTube feed",
    },
    telegram: {
        label: "Telegram channel",
        description: "Follow posts from a public Telegram channel.",
        detail: "Public channels only",
        recommended: false,
        icon: Send,
        addressLabel: "Telegram channel handle or URL",
        heading: "Which public Telegram channel?",
        placeholder: "durov",
        help: "Paste a public channel URL or enter the handle with or without @.",
        action: "Preview channel",
        loading: "Loading channel",
        loadingDescription: "Loading the public channel and its latest posts.",
        add: "Add Telegram feed",
    },
    x: {
        label: "X profile",
        description: "Follow posts from a public X profile.",
        detail: "Public profiles only",
        recommended: false,
        icon: XLogo,
        addressLabel: "X profile handle or URL",
        heading: "Which X profile?",
        placeholder: "egornomic",
        help: "Paste a profile URL or enter the handle with or without @.",
        action: "Preview profile",
        loading: "Loading profile",
        loadingDescription: "Checking for recent posts.",
        add: "Add X feed",
    },
} as const;

export const ADD_FEED_SOURCE_OPTIONS = feedSourceTypes.map((value) => ({
    value,
    ...feedSources[value],
}));
