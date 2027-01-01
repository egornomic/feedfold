import { existsSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { changedLines } from "./source.mjs";

export function coverage(source) {
    const result = {};
    const lcov = readFileSync("coverage/lcov.info", "utf8");
    // Keep uninstrumented sources visible without reporting deleted files
    // or the old names of files that moved.
    for (const file of source.changed) {
        if (/^src\/.*\.tsx?$/.test(file) && existsSync(file)) {
            result[file] = { measured: false };
        }
    }
    for (const record of lcov.split("end_of_record")) {
        const path = record.match(/^SF:(.+)$/m)?.[1];
        if (!path) {
            continue;
        }
        const file = relative(process.cwd(), path);
        if (!result[file]) {
            continue;
        }
        const added = changedLines(source, file);
        const lines = [...record.matchAll(/^DA:(\d+),(\d+)/gm)].filter((m) =>
            added.has(Number(m[1])),
        );
        const branches = [
            ...record.matchAll(/^BRDA:(\d+),\d+,\d+,([\d-]+)/gm),
        ].filter((m) => added.has(Number(m[1])));
        const missing = lines
            .filter((m) => Number(m[2]) === 0)
            .map((m) => Number(m[1]));
        const missingBranches = branches
            .filter((m) => !(Number(m[2]) > 0))
            .map((m) => Number(m[1]));
        result[file] = {
            measured: true,
            lines: lines.length,
            missing,
            branches: branches.length,
            missingBranches,
        };
        console.log(
            `${file}   ${lines.length - missing.length}/${lines.length} changed lines, ${branches.length - missingBranches.length}/${branches.length} branches covered`,
        );
    }
    return result;
}
