import { AlertTriangle, LoaderCircle } from "lucide-react";
import {
    type ReactNode,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import type { ApiInput } from "../../../shared/api/operations";
import type { AppSettings } from "../../../shared/types";
import { useDelayedPending } from "../../ui/loading";

export type SettingsChange = ApiInput<"updateSettings">;

export interface SettingsPreferencesProps {
    settings: AppSettings;
    saveSettings: (change: SettingsChange) => void;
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

export function SettingsError({ message }: { message: string }) {
    return (
        <div className="settings-error" role="alert">
            <AlertTriangle aria-hidden="true" size={16} />
            <span>{message}</span>
        </div>
    );
}
