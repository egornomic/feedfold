import { LoaderCircle, Plus } from "lucide-react";
import { useRef } from "react";
import type { AddFeedSourceType } from "../../../shared/app-routes.js";
import type { FeedChoices } from "../../../shared/feed-preview.js";
import {
    applyXPostOptions,
    DEFAULT_X_POSTS,
    xTimeline,
} from "../../../shared/x.js";
import { XPostChoices } from "../feeds/feed-choices.js";
import { feedSourceUrl } from "../feeds/feed-source.js";
import {
    ADD_FEED_SOURCE_OPTIONS,
    feedSources,
} from "../feeds/feed-source-options.js";
import { onboardingSources } from "./onboarding-sources.js";

export interface SetupDraft {
    address: string;
    choices: FeedChoices;
}

export function SetupAddress({
    source,
    draft,
    disabled,
    busy,
    searching,
    onSelect,
    onChange,
    onSubmit,
}: {
    source: AddFeedSourceType;
    draft: SetupDraft;
    disabled: boolean;
    busy: boolean;
    searching: boolean;
    onSelect: (source: AddFeedSourceType) => void;
    onChange: (draft: SetupDraft) => void;
    onSubmit: () => void;
}) {
    const inputRef = useRef<HTMLInputElement>(null);
    const { address, choices } = draft;
    const addingX =
        source === "x" ||
        (source === "rss" && !!xTimeline(feedSourceUrl(source, address)));
    const { addressLabel } = onboardingSources[source];
    const SourceIcon = feedSources[source].icon;

    return (
        <>
            <form
                className="onboarding-address"
                onSubmit={(event) => {
                    event.preventDefault();
                    onSubmit();
                }}
            >
                <label className="form-field">
                    <SourceIcon size={18} aria-hidden="true" />
                    <input
                        ref={inputRef}
                        name="feed-address"
                        type="text"
                        inputMode={source === "rss" ? "url" : "text"}
                        enterKeyHint="go"
                        autoCapitalize="none"
                        autoCorrect="off"
                        autoComplete="off"
                        spellCheck={false}
                        aria-label={addressLabel}
                        placeholder={
                            source === "rss" ? addressLabel : "@handle or URL"
                        }
                        value={address}
                        readOnly={busy}
                        onChange={(event) => {
                            onChange({ ...draft, address: event.target.value });
                        }}
                    />
                </label>
                <button
                    className="primary-button"
                    type="submit"
                    disabled={disabled || !address.trim()}
                >
                    {searching ? (
                        <LoaderCircle
                            className="spin"
                            size={16}
                            aria-hidden="true"
                        />
                    ) : (
                        <Plus size={16} aria-hidden="true" />
                    )}
                    Add
                </button>
            </form>
            <div className="onboarding-sources">
                {ADD_FEED_SOURCE_OPTIONS.map(({ value, label, icon: Icon }) => (
                    <button
                        type="button"
                        key={value}
                        aria-label={label}
                        aria-pressed={value === source}
                        className="quiet-button"
                        disabled={busy}
                        onMouseDown={(event) => {
                            if (document.activeElement === inputRef.current) {
                                event.preventDefault();
                            }
                        }}
                        onClick={(event) => {
                            onSelect(value);
                            if (
                                event.detail === 0 ||
                                window.matchMedia("(pointer: fine)").matches
                            ) {
                                inputRef.current?.focus({
                                    preventScroll: true,
                                });
                            }
                        }}
                    >
                        <Icon size={16} aria-hidden="true" />
                        <span>{onboardingSources[value].label}</span>
                    </button>
                ))}
            </div>
            {addingX && (
                <XPostChoices
                    value={choices.xPosts ?? DEFAULT_X_POSTS}
                    disabled={disabled}
                    onChange={(change) =>
                        onChange({
                            address,
                            choices: {
                                xPosts: applyXPostOptions(
                                    choices.xPosts,
                                    change,
                                ),
                            },
                        })
                    }
                />
            )}
        </>
    );
}
