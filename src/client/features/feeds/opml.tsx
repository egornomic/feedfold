import { Download, LoaderCircle, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "../../api/api";
import { errorMessage } from "../../api/api-contract";
import type { LibraryMutations } from "../../library/use-library";
import { Menu as BaseMenu } from "../../ui/menu";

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
