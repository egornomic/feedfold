import { BoundedMap } from "../../bounded-map.js";
import { shareRequest } from "../../network/share-request.js";

// An article, its thumbnail and its player use the same short-lived publisher URLs.
// Only metadata is shared. Each reader request still checks ownership and limits.
export function cachedPostMedia<T>(load: (id: string) => Promise<T>) {
    const cache = new BoundedMap<string, { value: T; expiresAt: number }>(256);
    const pending = new Map<string, Promise<T>>();
    return async (id: string) => {
        const cached = cache.get(id);
        if (cached && cached.expiresAt > Date.now()) {
            return cached.value;
        }
        return shareRequest(pending, id, async () => {
            const value = await load(id);
            cache.set(id, { value, expiresAt: Date.now() + 60_000 });
            return value;
        });
    };
}
