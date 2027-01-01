// Browser storage is optional. A full or disabled store must not prevent
// a verified session from opening, or delete unrelated data to make room.
export function storageArea(
    name: "localStorage" | "sessionStorage",
): Storage | null {
    try {
        return globalThis.window?.[name] ?? null;
    } catch {
        // A browser that blocks site data denies access to the property.
        return null;
    }
}

export function storeItem(storage: Storage | null, key: string, value: string) {
    if (!storage) {
        return false;
    }
    try {
        storage.setItem(key, value);
        return true;
    } catch (error) {
        if (
            error instanceof DOMException &&
            error.name === "QuotaExceededError"
        ) {
            return false;
        }
        throw error;
    }
}
