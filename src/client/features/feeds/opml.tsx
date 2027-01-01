import { useMutation } from "@tanstack/react-query";
import { Download, LoaderCircle, Upload } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { api } from "../../api/api";
import { errorMessage } from "../../api/api-contract";
import { useLibraryEdits } from "../../library/edits";
import { MenuItem } from "../../ui/menu";
import { OpmlInput } from "./opml-input";

export function OpmlActions({ menuItem = false }: { menuItem?: boolean }) {
    const edits = useLibraryEdits();
    const input = useRef<HTMLInputElement>(null);
    const Button = menuItem ? MenuItem : "button";
    const upload = useMutation({
        mutationFn: edits.importOpml,
        onSuccess(result) {
            const notes = [
                `${result.imported} imported`,
                `${result.duplicates} duplicates`,
            ];
            if (result.failed.length) {
                notes.push(`${result.failed.length} failed`);
            }
            toast(`OPML imported: ${notes.join(", ")}`);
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
