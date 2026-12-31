export const DATA_MODES = [
    { value: "demo", label: "Demo data" },
    { value: "worst", label: "Worst case" },
    { value: "empty", label: "Empty" },
    { value: "one", label: "One" },
    { value: "huge", label: "1,284 rows" },
] as const;
export type DataMode = (typeof DATA_MODES)[number]["value"];

export function selectedDataMode(): DataMode | null {
    const value = new URLSearchParams(window.location.search).get("data");
    return DATA_MODES.find((mode) => mode.value === value)?.value ?? null;
}
