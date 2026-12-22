import { useQueryClient } from "@tanstack/react-query";
import {
    ArrowRight,
    Check,
    ChevronDown,
    LoaderCircle,
    Minus,
    Plus,
    Rss,
    Upload,
    X,
} from "lucide-react";
import {
    type ComponentType,
    type Dispatch,
    type FormEvent,
    type SetStateAction,
    useEffect,
    useRef,
    useState,
} from "react";
import { feedSourceUrl } from "../../src/client/features/feeds/feed-source";
import { ADD_FEED_SOURCE_OPTIONS } from "../../src/client/features/feeds/feed-source-options";
import { BrandIdentity } from "../../src/client/ui/brand";
import type { AddFeedSourceType } from "../../src/shared/app-routes";
import {
    importFeeds,
    preview,
    type Subscription,
    type Suggestion,
    suggestions,
} from "./feeds";
import { Reader } from "./reader";

type Variant = ComponentType<{ feed: Suggestion }>;
const placeholder = {
    rss: "Website or feed URL",
    youtube: "YouTube @handle",
    telegram: "Telegram @handle",
    x: "X @handle",
};

function SuggestionRow({
    feed,
    Variant,
    added,
    toggle,
    busy,
}: {
    feed: Suggestion;
    Variant: Variant;
    added: boolean;
    busy: boolean;
    toggle: () => void;
}) {
    return (
        <li className="suggestion">
            <img
                alt=""
                src={feed.icon}
                width="36"
                height="36"
                referrerPolicy="no-referrer"
            />
            <div className="details">
                <Variant feed={feed} />
            </div>
            <button
                type="button"
                className="secondary-button toggle"
                disabled={!!busy}
                aria-pressed={added}
                aria-label={`${added ? "Remove" : "Add"} ${feed.title}`}
                onClick={toggle}
            >
                {added ? (
                    <>
                        <span className="selected">
                            <Check size={16} />
                            Added
                        </span>
                        <span className="remove">
                            <Minus size={16} />
                            Remove
                        </span>
                    </>
                ) : (
                    <span>
                        <Plus size={16} />
                        Add
                    </span>
                )}
            </button>
        </li>
    );
}

export function Setup({
    Variant,
    feeds,
    setFeeds,
}: {
    Variant: Variant;
    feeds: Subscription[];
    setFeeds: Dispatch<SetStateAction<Subscription[]>>;
}) {
    const [reading, setReading] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const [source, setSource] = useState<AddFeedSourceType>("rss");
    const [addresses, setAddresses] = useState({
        rss: "",
        youtube: "",
        telegram: "",
        x: "",
    });
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [failed, setFailed] = useState<string[]>([]);
    const client = useQueryClient();
    const file = useRef<HTMLInputElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const heading = useRef<HTMLHeadingElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const address = addresses[source];
    const SourceIcon =
        ADD_FEED_SOURCE_OPTIONS.find((option) => option.value === source)
            ?.icon ?? Rss;

    useEffect(() => {
        if (!reading) {
            heading.current?.focus({ preventScroll: true });
        }
    }, [reading]);
    useEffect(() => {
        const handleEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !busy) {
                setReading(true);
            }
        };
        document.addEventListener("keydown", handleEscape);
        return () => document.removeEventListener("keydown", handleEscape);
    }, [busy]);

    function clearMessages() {
        setError("");
        setNotice("");
        setFailed([]);
    }

    function toggle(feed: Subscription) {
        clearMessages();
        if (feeds.length === 1 && feeds[0]?.url === feed.url) {
            setExpanded(false);
        }
        setFeeds((current) =>
            current.some((f) => f.url === feed.url)
                ? current.filter((f) => f.url !== feed.url)
                : [...current, feed],
        );
    }

    async function add(event: FormEvent) {
        event.preventDefault();
        clearMessages();
        setBusy("Looking for a feed…");
        try {
            const url = feedSourceUrl(source, address);
            const result = await client.fetchQuery(preview(url));
            if (feeds.some((feed) => feed.url === result.feedUrl)) {
                setNotice(`${result.title} is already in your feed.`);
            } else {
                client.setQueryData(preview(result.feedUrl).queryKey, result);
                toggle({ url: result.feedUrl, title: result.title });
                setNotice(`${result.title} added.`);
            }
            setAddresses({ ...addresses, [source]: "" });
        } catch (caught) {
            setError((caught as Error).message);
        } finally {
            setBusy("");
        }
    }

    async function upload(selected: File) {
        clearMessages();
        setBusy("Importing subscriptions…");
        try {
            const result = importFeeds(await selected.text(), feeds);
            setFeeds([...feeds, ...result.feeds]);
            const messages = [`${result.feeds.length} imported`];
            if (result.duplicates) {
                messages.push(`${result.duplicates} already added`);
            }
            setNotice(messages.join(" · "));
            setFailed(result.failed);
        } catch (caught) {
            setError((caught as Error).message);
        } finally {
            setBusy("");
            content.current?.scrollTo(0, 0);
        }
    }

    if (reading) {
        return <Reader feeds={feeds} back={() => setReading(false)} />;
    }

    return (
        <main className="login-dialog setup" aria-labelledby="question">
            <header className="login-topbar">
                <BrandIdentity />
                {feeds.length > 0 && (
                    <button
                        className="quiet-button count"
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => {
                            setExpanded(!expanded);
                            content.current?.scrollTo(0, 0);
                        }}
                    >
                        {feeds.length} {feeds.length === 1 ? "feed" : "feeds"}{" "}
                        added <ChevronDown size={16} />
                    </button>
                )}
            </header>
            <div ref={content} className="setup-body">
                {expanded && feeds.length > 0 && (
                    <ul className="chosen">
                        {feeds.map((feed) => (
                            <li key={feed.url}>
                                <span>
                                    {feed.folder && (
                                        <small>{feed.folder} / </small>
                                    )}
                                    {feed.title}
                                </span>
                                <button
                                    className="icon-button"
                                    disabled={!!busy}
                                    type="button"
                                    aria-label={`Remove ${feed.title}`}
                                    onClick={() => toggle(feed)}
                                >
                                    <X size={16} />
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
                <h1 id="question" ref={heading} tabIndex={-1}>
                    What would you like to read?
                </h1>
                <form onSubmit={(event) => void add(event)}>
                    <label className="login-field">
                        <SourceIcon size={18} aria-hidden="true" />
                        <input
                            type="text"
                            inputMode={source === "rss" ? "url" : "text"}
                            ref={input}
                            spellCheck={false}
                            autoCapitalize="none"
                            autoCorrect="off"
                            aria-label={placeholder[source]}
                            placeholder={placeholder[source]}
                            autoComplete="off"
                            readOnly={!!busy}
                            value={address}
                            onChange={(event) => {
                                clearMessages();
                                setAddresses({
                                    ...addresses,
                                    [source]: event.target.value,
                                });
                            }}
                        />
                    </label>
                    <button
                        className="primary-button"
                        type="submit"
                        disabled={!address.trim() || !!busy}
                    >
                        {busy ? (
                            <LoaderCircle className="spin" size={16} />
                        ) : (
                            <Plus size={16} />
                        )}{" "}
                        Add
                    </button>
                </form>
                <div className="sources">
                    <span>Or add</span>
                    {ADD_FEED_SOURCE_OPTIONS.filter(
                        (option) => option.value !== source,
                    ).map(({ value, label, icon: Icon }) => (
                        <button
                            type="button"
                            key={value}
                            aria-label={label}
                            className="quiet-button"
                            disabled={!!busy}
                            onClick={() => {
                                clearMessages();
                                setSource(value);
                                input.current?.focus();
                            }}
                        >
                            <Icon size={16} aria-hidden="true" />
                            {value === "x" ? "profile" : label.split(" ")[0]}
                        </button>
                    ))}
                </div>
                {error && (
                    <p className="login-error" role="alert">
                        {error}
                    </p>
                )}
                <div role="status" className="feedback">
                    {busy || notice}
                </div>
                {failed.length > 0 && (
                    <details>
                        <summary>
                            {failed.length} invalid feed{" "}
                            {failed.length === 1 ? "address" : "addresses"}
                        </summary>
                        <ul>
                            {failed.map((title) => (
                                <li key={title}>{title}</li>
                            ))}
                        </ul>
                    </details>
                )}
                <h2>Suggested feeds</h2>
                <ul className="suggestions">
                    {suggestions.map((feed) => (
                        <SuggestionRow
                            key={feed.url}
                            feed={feed}
                            Variant={Variant}
                            busy={!!busy}
                            added={feeds.some((f) => f.url === feed.url)}
                            toggle={() => toggle(feed)}
                        />
                    ))}
                </ul>
            </div>
            <footer>
                <input
                    ref={file}
                    type="file"
                    hidden
                    accept=".opml,.xml,text/xml,application/xml"
                    onChange={(event) => {
                        const selected = event.target.files?.[0];
                        if (selected) {
                            void upload(selected);
                        }
                        event.target.value = "";
                    }}
                />
                <button
                    type="button"
                    className="quiet-button import"
                    disabled={!!busy}
                    onClick={() => file.current?.click()}
                    title="Bring feeds and folders from another reader"
                >
                    <Upload size={16} /> Import OPML
                </button>
                <button
                    type="button"
                    disabled={!!busy}
                    className={
                        feeds.length ? "primary-button" : "quiet-button skip"
                    }
                    onClick={() => setReading(true)}
                >
                    {feeds.length ? "Start reading" : "Skip for now"}{" "}
                    <ArrowRight size={16} />
                </button>
            </footer>
        </main>
    );
}
