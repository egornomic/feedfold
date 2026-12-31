import { Download, LoaderCircle, Menu, Upload } from "lucide-react";
import {
    type KeyboardEvent as ReactKeyboardEvent,
    type ReactNode,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { api } from "../../api/api";
import { errorMessage } from "../../api/api-contract";
import type { LibraryMutations } from "../../library/use-library";
import { useInterfaceState } from "../../session/provider";
import { useDelayedPending } from "../../ui/loading";
import { Menu as BaseMenu } from "../../ui/menu";

const dateFormatter = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
});
const relativeDateFormatter = new Intl.RelativeTimeFormat(undefined, {
    numeric: "auto",
    style: "short",
});

export function formatDate(value: string | null): string {
    return value ? dateFormatter.format(new Date(value)) : "Never";
}

export function formatRelativeDate(value: string | null): string {
    if (!value) {
        return "Never";
    }
    const seconds = (new Date(value).getTime() - Date.now()) / 1000;
    if (Math.abs(seconds) < 60) {
        return relativeDateFormatter.format(Math.round(seconds), "second");
    }
    const minutes = seconds / 60;
    if (Math.abs(minutes) < 60) {
        return relativeDateFormatter.format(Math.round(minutes), "minute");
    }
    const hours = minutes / 60;
    if (Math.abs(hours) < 24) {
        return relativeDateFormatter.format(Math.round(hours), "hour");
    }
    const days = hours / 24;
    if (Math.abs(days) < 30) {
        return relativeDateFormatter.format(Math.round(days), "day");
    }
    const months = days / 30;
    if (Math.abs(months) < 12) {
        return relativeDateFormatter.format(Math.round(months), "month");
    }
    return relativeDateFormatter.format(Math.round(months / 12), "year");
}

export function formatRefreshInterval(minutes: number): string {
    if (minutes < 60) {
        return `${minutes} minutes`;
    }
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

// Follow other tabs while this field has no unsaved changes.
export function useSettingDraft(saved: string) {
    const [draft, setDraft] = useState(saved);
    const [previous, setPrevious] = useState(saved);
    if (
        previous !== saved &&
        (draft.trim() === previous || draft.trim() === saved)
    ) {
        setDraft(saved);
        setPrevious(saved);
    }
    return [draft, setDraft] as const;
}

// Wait for React to re-enable the fields before restoring lost focus.
export function useFocusAfterSave(busy: boolean) {
    const origin = useRef<Element | null>(null);
    const [target, setTarget] = useState<HTMLElement | null>(null);
    useLayoutEffect(() => {
        if (!busy && target) {
            if (
                document.activeElement === document.body ||
                document.activeElement === origin.current
            ) {
                target.focus();
            }
            setTarget(null);
        }
    }, [busy, target]);
    return (field: HTMLElement | null) => {
        origin.current = document.activeElement;
        setTarget(field);
    };
}

export function handleTabListKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        return;
    }

    const tabs = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    );
    const currentIndex = tabs.indexOf(
        document.activeElement as HTMLButtonElement,
    );
    const nextIndex =
        event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : event.key === "ArrowRight"
                ? (Math.max(currentIndex, 0) + 1) % tabs.length
                : (currentIndex <= 0 ? tabs.length : currentIndex) - 1;

    event.preventDefault();
    tabs[nextIndex]?.focus();
    tabs[nextIndex]?.click();
}

export function SavingLabel({ saving }: { saving: boolean }) {
    const visible = useDelayedPending(saving, "settings");
    return (
        <span className="saving-label" role="status">
            {visible && (
                <>
                    <LoaderCircle
                        className="spin"
                        aria-hidden="true"
                        size={15}
                    />
                    Saving settings…
                </>
            )}
        </span>
    );
}

export function SettingsSection({
    title,
    description,
    busy,
    saving,
    children,
}: {
    title: string;
    description?: string;
    busy?: boolean;
    saving?: boolean;
    children: ReactNode;
}) {
    const heading = useId();
    return (
        <section
            className="settings-section"
            aria-labelledby={heading}
            aria-busy={busy ?? saving}
        >
            <div className="settings-heading">
                <h2 id={heading}>{title}</h2>
                {saving !== undefined && <SavingLabel saving={saving} />}
                {description && <p>{description}</p>}
            </div>
            <div className="settings-group">{children}</div>
        </section>
    );
}

export function PageHeader({
    title,
    description,
    actions,
}: {
    title: string;
    description?: string;
    actions?: ReactNode;
}) {
    const setNavOpen = useInterfaceState((state) => state.setNavOpen);
    return (
        <header className="page-header">
            <button
                className="icon-button menu-button"
                type="button"
                onClick={() => setNavOpen(true)}
                aria-label="Open navigation"
            >
                <Menu aria-hidden="true" size={19} />
            </button>
            <div className="page-header-copy">
                <h1>{title}</h1>
                {description ? <p>{description}</p> : null}
            </div>
            {actions ? (
                <div className="page-header-actions">{actions}</div>
            ) : null}
        </header>
    );
}

export function ImportOpmlButton({
    menuItem = false,
    mutations,
    showToast,
}: {
    menuItem?: boolean;
    mutations: LibraryMutations;
    showToast: (message: string) => void;
}) {
    const [busy, setBusy] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const Button = menuItem ? MenuButton : "button";

    return (
        <>
            <input
                ref={inputRef}
                hidden
                type="file"
                accept=".opml,.xml,text/xml,application/xml"
                onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file) {
                        return;
                    }
                    setBusy(true);
                    void mutations
                        .importOpml(file)
                        .then((result) => {
                            const notes = [
                                `${result.imported} imported`,
                                `${result.duplicates} duplicates`,
                            ];
                            if (result.failed.length > 0) {
                                notes.push(`${result.failed.length} failed`);
                            }
                            showToast(`OPML imported: ${notes.join(", ")}`);
                        })
                        .catch((error) =>
                            showToast(
                                `Could not import OPML: ${errorMessage(error)}`,
                            ),
                        )
                        .finally(() => setBusy(false));
                }}
            />
            <Button
                className="secondary-button"
                type="button"
                disabled={busy}
                onClick={() => inputRef.current?.click()}
            >
                {busy ? (
                    <LoaderCircle
                        className="spin"
                        aria-hidden="true"
                        size={16}
                    />
                ) : (
                    <Upload aria-hidden="true" size={16} />
                )}
                {busy ? "Importing OPML" : "Import OPML"}
            </Button>
        </>
    );
}

export function ExportOpmlLink({
    menuItem = false,
}: {
    menuItem?: boolean;
} = {}) {
    const Button = menuItem ? MenuButton : "button";
    const [busy, setBusy] = useState(false);
    return (
        <Button
            className="secondary-button"
            type="button"
            disabled={busy}
            onClick={() => {
                setBusy(true);
                void api
                    .exportOpml()
                    .catch((error) =>
                        window.alert(
                            `Could not export OPML: ${errorMessage(error)}`,
                        ),
                    )
                    .finally(() => setBusy(false));
            }}
        >
            {busy ? (
                <LoaderCircle className="spin" aria-hidden="true" size={16} />
            ) : (
                <Download aria-hidden="true" size={16} />
            )}
            {busy ? "Exporting OPML" : "Export OPML"}
        </Button>
    );
}

function MenuButton(props: React.ComponentProps<"button">) {
    return (
        <BaseMenu.Item
            render={<button {...props} />}
            nativeButton
            disabled={props.disabled}
        />
    );
}
