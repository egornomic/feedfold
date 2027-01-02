import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";

export const root = process.cwd();
export function git(...args) {
    return execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
    }).trimEnd();
}

export function exportTree(tree, destination) {
    mkdirSync(destination, { recursive: true });
    const archive = execFileSync("git", ["archive", tree], {
        cwd: root,
        maxBuffer: 128 * 1024 * 1024,
    });
    execFileSync("tar", ["-xf", "-", "-C", destination], { input: archive });
    mkdirSync(join(root, ".npm-cache"), { recursive: true });
    symlinkSync(join(root, ".npm-cache"), join(destination, ".npm-cache"));
}

export function source(mode, ref, baseRef) {
    const hosted =
        mode === "merge" && process.env.GITHUB_EVENT_NAME === "pull_request";
    const commit = git("rev-parse", "--verify", `${ref}^{commit}`);
    const dirty = Boolean(git("status", "--porcelain"));
    const snapshot = mode === "push" || (mode === "ci" && !dirty);
    let base;
    let tree;
    if (snapshot) {
        git(
            "fetch",
            "--quiet",
            "--tags",
            "origin",
            "+refs/heads/master:refs/remotes/origin/master",
        );
        base = git("rev-parse", "origin/master");
        tree = git("merge-tree", "--write-tree", base, commit);
    } else {
        base = hosted
            ? git("rev-parse", "HEAD^1")
            : git("merge-base", commit, baseRef);
        tree = dirty ? null : git("rev-parse", "HEAD^{tree}");
    }
    const range = tree ? [base, tree] : [base];
    const files = git(
        "diff",
        "--name-only",
        "--no-renames",
        "-z",
        ...range,
    ).split("\0");
    if (!tree) {
        files.push(
            ...git("ls-files", "--others", "--exclude-standard", "-z").split(
                "\0",
            ),
        );
    }
    const changed = files.filter(Boolean).sort();
    return { commit, base, tree, dirty, changed };
}

export function changedLines(
    { base, tree },
    file,
    { ignoreSpaceChange = false } = {},
) {
    if (
        !tree &&
        git("ls-files", "--others", "--exclude-standard", "--", file)
    ) {
        const lines = readFileSync(file, "utf8").split("\n");
        return new Set(lines.map((_, index) => index + 1));
    }
    const diff = git(
        "diff",
        "--unified=0",
        "--no-renames",
        ...(ignoreSpaceChange ? ["--ignore-space-change"] : []),
        base,
        ...(tree ? [tree] : []),
        "--",
        file,
    );
    const lines = new Set();
    for (const [, start, count = "1"] of diff.matchAll(
        /^@@ .*?\+(\d+)(?:,(\d+))? @@/gm,
    )) {
        for (let i = Number(start); i < Number(start) + Number(count); i++) {
            lines.add(i);
        }
    }
    return lines;
}
