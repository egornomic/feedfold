import type { Ref } from "react";
import type { ImportResult } from "../../../shared/opml.js";
import "./opml.css";

export function OpmlFailures({ failed }: Pick<ImportResult, "failed">) {
    return (
        <ul className="opml-failures">
            {failed.map(({ title, url, error }) => (
                <li key={url}>
                    <strong dir="auto">{title || url}</strong>
                    <p>{error}</p>
                </li>
            ))}
        </ul>
    );
}

export function OpmlInput({
    ref,
    onFile,
}: {
    ref: Ref<HTMLInputElement>;
    onFile: (file: File) => void;
}) {
    return (
        <input
            ref={ref}
            name="subscriptions"
            hidden
            type="file"
            accept=".opml,.xml,text/x-opml,text/xml,application/xml"
            onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) {
                    onFile(file);
                }
            }}
        />
    );
}
