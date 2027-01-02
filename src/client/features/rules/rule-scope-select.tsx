import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, Folder, Layers, Rss, Search } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import type { RuleScope } from "../../../shared/rules";
import type { BootstrapData } from "../../../shared/types";
import { byFolderName, folderTree } from "../../library/folders";
import { feedHost } from "../feeds/feed-format";

type Scopes = Pick<BootstrapData, "feeds" | "folders">;

function scopeOptions({ feeds, folders }: Scopes) {
    const { paths } = folderTree(folders.toSorted(byFolderName));
    const byTitle = Map.groupBy(feeds, (feed) => feed.title);
    const collator = new Intl.Collator(undefined, {
        numeric: true,
        sensitivity: "base",
    });
    return [
        {
            scope: { feedId: null, folderId: null },
            label: "All feeds",
            icon: Layers,
            detail: "",
            search: "",
        },
        ...Array.from(paths, ([id, path]) => ({
            scope: { feedId: null, folderId: id },
            label: path,
            icon: Folder,
            detail: "",
            search: "",
        })),
        ...feeds
            .toSorted((a, b) => collator.compare(a.title, b.title))
            .map((feed) => {
                const path =
                    feed.folderId === null ? "" : paths.get(feed.folderId);
                const source =
                    byTitle.get(feed.title)?.length === 1
                        ? feedHost(feed.siteUrl ?? feed.feedUrl)
                        : feedHost(feed.feedUrl) +
                          new URL(feed.feedUrl).pathname;
                return {
                    scope: { feedId: feed.id, folderId: null },
                    label: feed.title,
                    icon: Rss,
                    detail: path ? `${path} · ${source}` : source,
                    search: [feed.title, path, feed.siteUrl, feed.feedUrl]
                        .join(" ")
                        .toLocaleLowerCase(),
                };
            }),
    ];
}

type ScopeOption = ReturnType<typeof scopeOptions>[number];

function scopeKey({ scope }: ScopeOption) {
    return `${scope.feedId}/${scope.folderId}`;
}

function filterScopes(options: ScopeOption[], query: string) {
    if (!query.trim()) {
        return options;
    }
    const words = query.trim().toLocaleLowerCase().split(/\s+/);
    const matches = (text: string) =>
        words.every((word) => text.includes(word));
    const names: ScopeOption[] = [];
    const others: ScopeOption[] = [];
    for (const option of options) {
        if (matches(option.label.toLocaleLowerCase())) {
            names.push(option);
        } else if (matches(option.search)) {
            others.push(option);
        }
    }
    return names.concat(others);
}

export function useRuleScopes({ feeds, folders }: Scopes, value: RuleScope) {
    const options = useMemo(
        () => scopeOptions({ feeds, folders }),
        [feeds, folders],
    );
    const selectedIndex = options.findIndex(
        ({ scope }) =>
            scope.feedId === value.feedId && scope.folderId === value.folderId,
    );
    const selected = options[selectedIndex];
    const label =
        selected?.label ??
        (value.feedId === null ? "Folder removed" : "Feed removed");
    return { options, selectedIndex, selected, label };
}

export function RuleScopeSelect({
    options,
    selectedIndex,
    selected,
    label,
    onChange,
}: ReturnType<typeof useRuleScopes> & {
    onChange: (value: RuleScope) => void;
}) {
    const [query, setQuery] = useState("");
    const list = useRef<VirtuosoHandle>(null);
    const filtered = useMemo(
        () => filterScopes(options, query),
        [options, query],
    );
    const virtualized = filtered.length > 12;

    function renderOption(option: ScopeOption, index: number) {
        return (
            <Combobox.Item
                key={scopeKey(option)}
                aria-posinset={index + 1}
                aria-setsize={filtered.length}
                index={index}
                value={option}
                className="dropdown-select-option"
            >
                <option.icon size={16} aria-hidden="true" />
                <span>
                    {option.label}
                    {option.detail && <small>{option.detail}</small>}
                </span>
                <Combobox.ItemIndicator>
                    <Check size={15} aria-hidden="true" />
                </Combobox.ItemIndicator>
            </Combobox.Item>
        );
    }

    return (
        <Combobox.Root<ScopeOption>
            items={options}
            value={selected ?? null}
            onValueChange={(option) => {
                if (option) {
                    onChange(option.scope);
                }
            }}
            inputValue={query}
            onInputValueChange={setQuery}
            filteredItems={filtered}
            virtualized={virtualized}
            onItemHighlighted={(_, { index, reason }) => {
                if (index >= 0 && reason !== "pointer") {
                    list.current?.scrollIntoView({ index });
                }
            }}
            autoHighlight
        >
            <Combobox.Label>Apply to</Combobox.Label>
            <Combobox.Trigger
                className="dropdown-select-trigger rule-scope-trigger"
                title={label}
                aria-invalid={!selected}
            >
                {selected && <selected.icon aria-hidden="true" size={16} />}
                <span>{label}</span>
                <Combobox.Icon>
                    <ChevronDown aria-hidden="true" size={16} />
                </Combobox.Icon>
            </Combobox.Trigger>
            <Combobox.Portal>
                <Combobox.Positioner
                    className="overlay-positioner"
                    align="end"
                    sideOffset={6}
                    collisionPadding={8}
                >
                    <Combobox.Popup className="overlay-menu dropdown-menu-surface rule-scope-menu">
                        <div className="rule-scope-search">
                            <Search size={16} aria-hidden="true" />
                            <Combobox.Input
                                aria-label="Search feeds or folders"
                                placeholder="Search feeds or folders"
                                type="search"
                            />
                        </div>
                        <Combobox.Empty className="rule-scope-empty">
                            No feeds or folders found.
                        </Combobox.Empty>
                        <Combobox.List className="rule-scope-list">
                            {virtualized ? (
                                <Virtuoso
                                    ref={list}
                                    className="rule-scope-scroll"
                                    style={{
                                        height: "var(--scope-menu-height)",
                                    }}
                                    data={filtered}
                                    initialTopMostItemIndex={
                                        query || selectedIndex <= 0
                                            ? 0
                                            : {
                                                  index: selectedIndex,
                                                  align: "center",
                                              }
                                    }
                                    tabIndex={-1}
                                    computeItemKey={(_, option) =>
                                        scopeKey(option)
                                    }
                                    itemContent={(index, option) =>
                                        renderOption(option, index)
                                    }
                                />
                            ) : (
                                filtered.map(renderOption)
                            )}
                        </Combobox.List>
                    </Combobox.Popup>
                </Combobox.Positioner>
            </Combobox.Portal>
        </Combobox.Root>
    );
}
