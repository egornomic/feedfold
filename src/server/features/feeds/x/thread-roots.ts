import { compareXPostIds } from "../../../../shared/x.js";

// Each conversation page starts with its earliest visible post. When two
// pages contain the same post, all their parts share the older opening ID.
export function earlierThreadRoots(overlaps: [string, string][]) {
    const earlier = new Map<string, string>();
    for (const [left, right] of overlaps) {
        const a = earlier.get(left) ?? left;
        const b = earlier.get(right) ?? right;
        if (a === b) {
            continue;
        }
        const [first, later] = compareXPostIds(a, b) < 0 ? [a, b] : [b, a];
        for (const [id, root] of earlier) {
            if (root === later) {
                earlier.set(id, first);
            }
        }
        earlier.set(later, first);
    }
    return earlier;
}
