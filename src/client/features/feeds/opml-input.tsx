import type { Ref } from "react";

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
