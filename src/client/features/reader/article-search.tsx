import { Search, X } from "lucide-react";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import type { ReaderRoute } from "../../../shared/app-routes";
import { ARTICLE_SEARCH_MAX_LENGTH } from "../../../shared/reading-options";
import { useInterfaceState } from "../../session/provider";
import { useMotionPresence } from "../../ui/motion";

interface ArticleSearchProps {
    route: ReaderRoute;
    onSearch: (value: string) => void;
    readingArticle: boolean;
}

export function ArticleSearch({
    route,
    onSearch,
    readingArticle,
}: ArticleSearchProps) {
    const navOpen = useInterfaceState((state) => state.navOpen);
    const searchOpen = useInterfaceState((state) => state.searchOpen);
    const setSearchOpen = useInterfaceState((state) => state.setSearchOpen);
    const [input, setInput] = useState(route.search);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const searchToggleRef = useRef<HTMLButtonElement>(null);
    const searchExpanded = searchOpen || Boolean(route.search);
    const searchPresence = useMotionPresence(searchExpanded, { subtree: true });
    const searchTooLong = input.trim().length > ARTICLE_SEARCH_MAX_LENGTH;

    useLayoutEffect(() => {
        setInput(route.search);
    }, [route]);

    useLayoutEffect(() => {
        if (searchOpen) {
            searchInputRef.current?.focus();
        }
    }, [searchOpen]);

    useEffect(() => () => setSearchOpen(false), [setSearchOpen]);

    const openSearch = useCallback(() => {
        if (!searchExpanded) {
            setInput("");
        }
        setSearchOpen(true);
        searchInputRef.current?.focus();
    }, [searchExpanded, setSearchOpen]);

    useEffect(() => {
        const find = (event: KeyboardEvent) => {
            if (
                (event.metaKey || event.ctrlKey) &&
                event.key.toLowerCase() === "f" &&
                !(
                    event.target instanceof Element &&
                    event.target.closest('[role="dialog"]')
                ) &&
                !readingArticle &&
                !navOpen
            ) {
                event.preventDefault();
                openSearch();
            }
        };
        window.addEventListener("keydown", find);
        return () => window.removeEventListener("keydown", find);
    }, [navOpen, readingArticle, openSearch]);

    function closeSearch() {
        setSearchOpen(false);
        onSearch("");
        searchToggleRef.current?.focus();
    }

    const label = searchExpanded ? "Close search" : "Search articles";
    return (
        <>
            <button
                ref={searchToggleRef}
                className="icon-button search-toggle"
                type="button"
                aria-label={label}
                aria-expanded={searchExpanded}
                aria-controls={
                    searchExpanded ? "article-search-form" : undefined
                }
                data-tooltip={label}
                onClick={searchExpanded ? closeSearch : openSearch}
            >
                {searchExpanded ? (
                    <X aria-hidden="true" size={19} />
                ) : (
                    <Search aria-hidden="true" size={19} />
                )}
            </button>
            {searchPresence.present ? (
                <div
                    className="search-presence"
                    data-motion-state={searchPresence.state}
                    ref={searchPresence.ref}
                >
                    <form
                        id="article-search-form"
                        className="search-form"
                        data-motion-state={searchPresence.state}
                        inert={!searchExpanded}
                        aria-label="Article search"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (searchTooLong) {
                                searchInputRef.current?.focus();
                                return;
                            }
                            onSearch(input);
                        }}
                        onKeyDown={(event) => {
                            if (event.key !== "Escape") {
                                return;
                            }
                            event.preventDefault();
                            event.stopPropagation();
                            closeSearch();
                        }}
                    >
                        <Search aria-hidden="true" size={16} />
                        <label className="sr-only" htmlFor="article-search">
                            Search articles
                        </label>
                        <input
                            ref={searchInputRef}
                            id="article-search"
                            type="search"
                            value={input}
                            placeholder="Search titles and article text"
                            aria-invalid={searchTooLong || undefined}
                            aria-describedby={
                                searchTooLong
                                    ? "article-search-error"
                                    : undefined
                            }
                            onChange={(event) => setInput(event.target.value)}
                        />
                        {input || route.search ? (
                            <button
                                type="button"
                                onClick={() => {
                                    onSearch("");
                                    setInput("");
                                    openSearch();
                                }}
                                aria-label="Clear search"
                            >
                                <X aria-hidden="true" size={15} />
                            </button>
                        ) : null}
                        <button className="search-submit" type="submit">
                            Search
                        </button>
                    </form>
                    <div
                        id="article-search-error"
                        className="search-error"
                        role="status"
                    >
                        {searchTooLong
                            ? `Use ${ARTICLE_SEARCH_MAX_LENGTH} characters or fewer.`
                            : null}
                    </div>
                </div>
            ) : null}
        </>
    );
}
