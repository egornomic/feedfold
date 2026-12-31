import { Autocomplete } from "@base-ui/react/autocomplete";
import { Folder, Rss, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { GroupedVirtuoso, type GroupedVirtuosoHandle } from "react-virtuoso";
import type { BootstrapData } from "../../../shared/types";
import { UnreadIndicator } from "../../library/unread-indicator";
import {
    useInterfaceState,
    useReaderPreferences,
} from "../../session/provider";
import { Modal } from "../../ui/dialog";
import { type Destination, destinations, jumpResults } from "./jump";
import "./jump-dialog.css";

interface JumpProps {
    bootstrap: BootstrapData;
    onJump: (item: Destination) => void;
}

export function JumpDialog({ bootstrap, onJump }: JumpProps) {
    const isOpen = useInterfaceState((state) => state.jumpOpen);
    const setIsOpen = useInterfaceState((state) => state.setJumpOpen);
    const dialogRef = useRef<HTMLDivElement>(null);
    const confirmed = useRef(false);
    return (
        <Modal
            dialog={{ isOpen, setIsOpen, dialogRef }}
            aria-label="Jump to a feed or folder"
            className="jump-dialog"
            outsideDismiss
            initialFocus={() => {
                confirmed.current = false;
                return dialogRef.current?.querySelector("input");
            }}
            finalFocus={() => !confirmed.current}
        >
            <JumpSearch
                bootstrap={bootstrap}
                onJump={(item) => {
                    confirmed.current = true;
                    setIsOpen(false);
                    onJump(item);
                }}
            />
        </Modal>
    );
}

function JumpSearch({ bootstrap, onJump }: JumpProps) {
    const [query, setQuery] = useState("");
    const setOpen = useInterfaceState((state) => state.setJumpOpen);
    const recent = useReaderPreferences((state) => state.recentDestinations);
    const items = useMemo(() => destinations(bootstrap), [bootstrap]);
    const groups = useMemo(
        () => jumpResults(items, recent, query),
        [items, recent, query],
    );

    const list = useRef<GroupedVirtuosoHandle>(null);
    const results = useMemo(
        () => groups.flatMap((group) => group.items),
        [groups],
    );
    const virtualized = results.length > 50;
    function renderItem(index: number) {
        const item = results[index];
        if (!item) {
            return null;
        }
        const Icon = item.scope === "folder" ? Folder : Rss;
        return (
            <Autocomplete.Item
                className="jump-item"
                key={item.key}
                index={index}
                aria-setsize={results.length}
                aria-posinset={index + 1}
                value={item}
                onClick={() => onJump(item)}
                title={[item.path, item.name].filter(Boolean).join(" / ")}
            >
                <Icon size={16} aria-hidden="true" />
                <span className="sr-only">{item.scope}</span>
                <span className="truncate" dir="auto" title={item.name}>
                    {item.name}
                </span>
                {item.path && (
                    <span
                        className="jump-path truncate"
                        dir="auto"
                        title={item.path}
                    >
                        {item.path}
                    </span>
                )}
                {item.unreadCount > 0 && (
                    <UnreadIndicator count={item.unreadCount} variant="jump" />
                )}
            </Autocomplete.Item>
        );
    }

    return (
        <Autocomplete.Root<Destination>
            inline
            open
            autoHighlight="always"
            keepHighlight
            items={items}
            filteredItems={results}
            virtualized={virtualized}
            onItemHighlighted={(item, details) => {
                if (item && details.reason !== "pointer") {
                    list.current?.scrollIntoView({ index: details.index });
                }
            }}
            itemToStringValue={(item) => item.name}
            value={query}
            onValueChange={(value, details) => {
                if (details.reason !== "item-press") {
                    setQuery(value);
                }
            }}
        >
            <div className="jump-field">
                <Search size={18} aria-hidden="true" />
                <Autocomplete.Input
                    aria-label="Feed or folder name"
                    placeholder="Jump to a feed or folder…"
                    spellCheck={false}
                    autoCapitalize="none"
                />
                <button
                    className="icon-button"
                    type="button"
                    aria-label="Close jump dialog"
                    onClick={() => setOpen(false)}
                >
                    <X size={18} aria-hidden="true" />
                </button>
            </div>
            <Autocomplete.Empty className="jump-empty">
                No feeds or folders found
            </Autocomplete.Empty>
            <Autocomplete.List className="jump-list">
                {virtualized ? (
                    <GroupedVirtuoso
                        className="jump-scroll"
                        ref={list}
                        groupCounts={groups.map((group) => group.items.length)}
                        groupContent={(index) => (
                            <div className="jump-label">
                                {groups[index]?.label}
                            </div>
                        )}
                        itemContent={renderItem}
                        initialItemCount={12}
                    />
                ) : (
                    groups.map((group) => (
                        <Autocomplete.Group key={group.label}>
                            <Autocomplete.GroupLabel className="jump-label">
                                {group.label}
                            </Autocomplete.GroupLabel>
                            {group.items.map((item) =>
                                renderItem(results.indexOf(item)),
                            )}
                        </Autocomplete.Group>
                    ))
                )}
            </Autocomplete.List>
        </Autocomplete.Root>
    );
}
