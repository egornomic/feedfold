import { ListTree } from "lucide-react";
import { createStore, useStore } from "../../src/client/app/store";
import type { ReadingMode } from "../../src/shared/types";

type PreviewMode = ReadingMode | "grouped";
const preview = createStore(() => ({ grouped: true }));

export function useGrouped() {
    return useStore(preview, (state) => state.grouped);
}

export function usePreviewMode(
    original: ReadingMode,
    change: (mode: ReadingMode) => void,
) {
    const grouped = useGrouped();
    return {
        mode: grouped && original === "magazine" ? "grouped" : original,
        onModeChange(mode: PreviewMode) {
            preview.setState({ grouped: mode === "grouped" });
            change(mode === "grouped" ? "magazine" : mode);
        },
    } as const;
}

export function GroupedButton({
    mode,
    onModeChange,
}: ReturnType<typeof usePreviewMode>) {
    return (
        <button
            type="button"
            aria-label="Grouped view"
            data-tooltip="Grouped view"
            aria-pressed={mode === "grouped"}
            onClick={() => onModeChange("grouped")}
        >
            <ListTree aria-hidden="true" size={16} />
        </button>
    );
}
