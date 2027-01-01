import { AlertTriangle, Keyboard, X } from "lucide-react";
import { useRef } from "react";
import { useInterfaceState } from "../../session/provider";
import { Kbd } from "../../ui/controls";
import { Modal } from "../../ui/dialog";
import {
    goToShortcuts,
    jumpShortcut,
    readerShortcuts,
    readingViews,
} from "./shortcuts";
import "./shortcut-help.css";

const shortcuts = [
    [`${readerShortcuts.next} / →`, "Next article"],
    [`${readerShortcuts.previous} / ←`, "Previous article"],
    [
        `Shift ${readerShortcuts.next}`,
        "Skip the rest of the group and mark it as read",
        "group",
    ],
    ["Space", "Scroll one article page"],
    [readerShortcuts.read, "Toggle read state"],
    [readerShortcuts.save, "Save or remove from Saved"],
    [readerShortcuts.copy, "Copy the active article link"],
    [readerShortcuts.source, "Open active article source"],
    [readerShortcuts.fullText, "Toggle feed text and full article"],
    [readerShortcuts.summary, "Open or create a summary"],
    [readerShortcuts.translate, "Toggle article translation"],
    [readerShortcuts.refresh, "Refresh the current view", "refresh"],
    [`Shift ${readerShortcuts.refresh}`, "Refresh all feeds", "refresh"],
    [readerShortcuts.smaller, "Decrease article text size"],
    [readerShortcuts.larger, "Increase article text size"],
    ...readingViews.map(
        ({ shortcut, label }) => [shortcut, `${label} view`] as const,
    ),
    [readerShortcuts.help, "Show shortcut reference"],
] as const;

export function ShortcutReference({
    compact = false,
    manualRefreshEnabled,
    groupRelatedArticles,
}: {
    compact?: boolean;
    manualRefreshEnabled: boolean;
    groupRelatedArticles: boolean;
}) {
    const visibleShortcuts = shortcuts.filter(
        ([, , requires]) =>
            (manualRefreshEnabled || requires !== "refresh") &&
            (groupRelatedArticles || requires !== "group"),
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
                    {goToShortcuts.map(({ key, label }) => (
                        <div key={key}>
                            <dt>
                                <Kbd>g {key}</Kbd>
                            </dt>
                            <dd>{label}</dd>
                        </div>
                    ))}
                </dl>
            </div>
        </div>
    );
}

function ShortcutHelp({
    enabled,
    manualRefreshEnabled,
    groupRelatedArticles,
}: {
    enabled: boolean;
    manualRefreshEnabled: boolean;
    groupRelatedArticles: boolean;
}) {
    const open = useInterfaceState((state) => state.shortcutHelpOpen);
    const origin = useInterfaceState((state) => state.shortcutHelpOrigin);
    const onOpenChange = useInterfaceState(
        (state) => state.setShortcutHelpOpen,
    );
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
                <div className="shortcuts-disabled with-inline-icon">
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
