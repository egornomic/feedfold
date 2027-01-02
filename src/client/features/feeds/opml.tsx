import { useMutation } from "@tanstack/react-query";
import { Download, LoaderCircle, Upload } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import type { ImportResult } from "../../../shared/opml";
import { api } from "../../api/api";
import { useLibraryEdits } from "../../library/edits";
import { useInterfaceState } from "../../session/provider";
import { Modal, useDialog } from "../../ui/dialog";
import { errorMessage } from "../../ui/error-message.js";
import { MenuItem } from "../../ui/menu";
import { OpmlFailures, OpmlInput } from "./opml-input";

function importCounts({ imported, duplicates }: ImportResult) {
    return `${imported} imported, ${duplicates} ${duplicates === 1 ? "duplicate" : "duplicates"}`;
}

export default function OpmlReport({ result }: { result: ImportResult }) {
    const setReport = useInterfaceState((state) => state.setOpmlReport);
    const dialog = useDialog(() => setReport(null));
    const count = result.failed.length;
    return (
        <Modal
            dialog={dialog}
            className="management-dialog opml-report"
            aria-label="OPML import"
        >
            <div className="management-dialog-body">
                <h2>OPML import</h2>
                <p>{importCounts(result)}</p>
                <h3>
                    {count} {count === 1 ? "feed" : "feeds"} could not be
                    imported
                </h3>
                <p>Correct the entries in the file and import it again.</p>
                <OpmlFailures failed={result.failed} />
            </div>
            <div className="management-dialog-footer">
                <span />
                <button
                    type="button"
                    className="primary-button"
                    onClick={dialog.close}
                >
                    Close
                </button>
            </div>
        </Modal>
    );
}

export function OpmlActions({ menuItem = false }: { menuItem?: boolean }) {
    const edits = useLibraryEdits();
    const setReport = useInterfaceState((state) => state.setOpmlReport);
    const input = useRef<HTMLInputElement>(null);
    const Button = menuItem ? MenuItem : "button";
    const upload = useMutation({
        mutationFn: edits.importOpml,
        onSuccess(result) {
            if (result.failed.length) {
                setReport(result);
            } else {
                toast(`OPML imported: ${importCounts(result)}`);
            }
        },
        onError(error) {
            toast.error(`Could not import OPML: ${errorMessage(error)}`);
        },
    });
    const download = useMutation({
        mutationFn: api.exportOpml,
        onError(error) {
            toast.error(`Could not export OPML: ${errorMessage(error)}`);
        },
    });

    return (
        <>
            <OpmlInput ref={input} onFile={upload.mutate} />
            <Button
                className="secondary-button"
                type="button"
                disabled={upload.isPending}
                onClick={() => input.current?.click()}
            >
                {upload.isPending ? (
                    <LoaderCircle
                        className="spin"
                        aria-hidden="true"
                        size={16}
                    />
                ) : (
                    <Upload aria-hidden="true" size={16} />
                )}
                {upload.isPending ? "Importing OPML" : "Import OPML"}
            </Button>
            <Button
                className="secondary-button"
                type="button"
                disabled={download.isPending}
                onClick={() => download.mutate()}
            >
                {download.isPending ? (
                    <LoaderCircle
                        className="spin"
                        aria-hidden="true"
                        size={16}
                    />
                ) : (
                    <Download aria-hidden="true" size={16} />
                )}
                {download.isPending ? "Exporting OPML" : "Export OPML"}
            </Button>
        </>
    );
}
