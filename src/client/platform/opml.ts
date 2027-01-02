import { OPML_FILENAME, OPML_MEDIA_TYPE } from "../../shared/opml.js";

export function downloadOpml(opml: string, fileName = OPML_FILENAME) {
    const url = URL.createObjectURL(
        new Blob([opml], { type: OPML_MEDIA_TYPE }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
}
