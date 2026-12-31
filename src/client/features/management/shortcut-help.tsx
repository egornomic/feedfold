import { AlertTriangle, Keyboard, X } from "lucide-react";
import { useRef } from "react";
import { Kbd } from "../../ui/controls";
import { Modal } from "../../ui/dialog";
import type { AnimationOrigin } from "../../ui/motion";
import { jumpShortcut } from "../navigation/jump";
import { readingViews } from "../reader/reading-views";
import "./shortcut-help.css";

const shortcuts = [
    ["J / →", "Next article"],
    ["K / ←", "Previous article"],
    ["Shift J", "Skip the rest of the group and mark it as read"],
    ["Space", "Scroll one article page"],
    ["U", "Toggle read state"],
    ["S", "Save or remove from Saved"],
    ["C", "Copy the active article link"],
    ["O", "Open active article source"],
    ["W", "Toggle feed text and full article"],
    ["M", "Open or create a summary"],
    ["T", "Toggle article translation"],
    ["R", "Refresh the current view"],
    ["Shift R", "Refresh all feeds"],
    ["[", "Decrease article text size"],
    ["]", "Increase article text size"],
    ...readingViews.map(
        ({ shortcut, label }) => [shortcut, `${label} view`] as const,
    ),
    ["?", "Show shortcut reference"],
] as const;

const refreshShortcutKeys = new Set(["R", "Shift R"]);

export function ShortcutReference({
    compact = false,
    manualRefreshEnabled = true,
    groupRelatedArticles,
}: {
    compact?: boolean;
    manualRefreshEnabled?: boolean;
    groupRelatedArticles: boolean;
}) {
    const visibleShortcuts = shortcuts.filter(
        ([key]) =>
            (manualRefreshEnabled || !refreshShortcutKeys.has(key)) &&
            (groupRelatedArticles || key !== "Shift J"),
    );
    return (
        <div className={`shortcut-reference${compact ? " is-compact" : ""}`}>
            <dl>
                {visibleShortcuts.map(([key, label]) => (
                    <div key={key}>
                        <dt>
                            <Kbd>{key}</Kbd>
                        </dt>
                        <dd>{label}</dd>
                    </div>
                ))}
            </dl>
            <div className="shortcut-groups">
                <h3>Go to</h3>
                <dl>
                    <div>
                        <dt>
                            <Kbd>{jumpShortcut()}</Kbd>
                        </dt>
                        <dd>Jump to a feed or folder</dd>
                    </div>
                    <div>
                        <dt>
                            <Kbd>g u</Kbd>
                        </dt>
                        <dd>Unread</dd>
                    </div>
                    <div>
                        <dt>
                            <Kbd>g s</Kbd>
                        </dt>
                        <dd>Saved</dd>
                    </div>
                    <div>
                        <dt>
                            <Kbd>g a</Kbd>
                        </dt>
                        <dd>All articles</dd>
                    </div>
                    <div>
                        <dt>
                            <Kbd>g f</Kbd>
                        </dt>
                        <dd>Manage feeds</dd>
                    </div>
                    <div>
                        <dt>
                            <Kbd>g r</Kbd>
                        </dt>
                        <dd>Rules</dd>
                    </div>
                    <div>
                        <dt>
                            <Kbd>g ,</Kbd>
                        </dt>
                        <dd>Settings</dd>
                    </div>
                </dl>
            </div>
        </div>
    );
}

function ShortcutHelp({
    open,
    enabled,
    manualRefreshEnabled,
    groupRelatedArticles,
    onOpenChange,
    origin,
}: {
    open: boolean;
    enabled: boolean;
    manualRefreshEnabled: boolean;
    groupRelatedArticles: boolean;
    onOpenChange: (open: boolean) => void;
    origin?: AnimationOrigin | undefined;
}) {
    const dialogRef = useRef<HTMLDivElement>(null);
    const close = () => onOpenChange(false);

    return (
        <Modal
            dialog={{ isOpen: open, setIsOpen: onOpenChange, dialogRef }}
            origin={origin}
            className="shortcut-dialog"
            aria-labelledby="shortcut-dialog-title"
        >
            <div className="dialog-heading">
                <div>
                    <span className="dialog-icon" aria-hidden="true">
                        <Keyboard size={18} />
                    </span>
                    <h2 id="shortcut-dialog-title">Keyboard shortcuts</h2>
                </div>
                <button
                    className="icon-button"
                    type="button"
                    onClick={close}
                    aria-label="Close shortcuts"
                >
                    <X aria-hidden="true" size={18} />
                </button>
            </div>
            {!enabled ? (
                <div className="shortcuts-disabled">
                    <AlertTriangle aria-hidden="true" size={16} />
                    <span>
                        Single-key shortcuts are off. Turn them on in Settings;
                        Tab navigation still works.
                    </span>
                </div>
            ) : null}
            <ShortcutReference
                manualRefreshEnabled={manualRefreshEnabled}
                groupRelatedArticles={groupRelatedArticles}
            />
            <div className="dialog-footer">
                <p>
                    Single-key shortcuts pause while you type in a form field.
                </p>
                <button
                    className="primary-button"
                    type="button"
                    onClick={close}
                >
                    Close
                </button>
            </div>
        </Modal>
    );
}

export default ShortcutHelp;
