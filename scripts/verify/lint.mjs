import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../run-command.mjs";
import { verifiedDownload } from "../verified-download.mjs";

// Use the same checksum-pinned release archives in fresh worktrees and on Linux.
const platform = `${process.platform}-${process.arch}`;
const actionlint = {
    "darwin-arm64":
        "aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f",
    "darwin-x64":
        "5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644",
    "linux-arm64":
        "325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6",
    "linux-x64":
        "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8",
};
const shellcheck = {
    "darwin-arm64":
        "c014f7e5f766d68c9ce6f2cd322f8c2b7e531dc7ad7f008b30ec76b6d606a307",
    "darwin-x64":
        "5d7d970bb3b1f4bbc085bb832931732628969873df9e13678cd0204ab540fc65",
    "linux-arm64":
        "67c620344c90f87fe229844d537bc45499c9e6bb93efeb136d0ccf05b6f51aed",
    "linux-x64":
        "11b3672390576d2dc9d7172d52d51a90f917100b07e0f840a1a96bcc6bc9294e",
};
const bin = await mkdtemp(join(tmpdir(), "feedfold-lint-"));
try {
    const os = process.platform;
    const [actions, shell] = await Promise.all([
        verifiedDownload(
            `https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_${os}_${process.arch === "arm64" ? "arm64" : "amd64"}.tar.gz`,
            actionlint[platform],
        ),
        verifiedDownload(
            `https://github.com/koalaman/shellcheck/releases/download/v0.12.0/shellcheck-v0.12.0.${os}.${process.arch === "arm64" ? "aarch64" : "x86_64"}.tar.gz`,
            shellcheck[platform],
        ),
    ]);
    await run("tar", ["-xzf", actions, "-C", bin, "actionlint"]);
    await run("tar", [
        "-xzf",
        shell,
        "-C",
        bin,
        "--strip-components=1",
        "shellcheck-v0.12.0/shellcheck",
    ]);
    const scripts = (await readdir("scripts"))
        .filter((name) => name.endsWith(".sh"))
        .map((name) => join("scripts", name));
    await run(join(bin, "shellcheck"), [...scripts, "scripts/hooks/pre-push"]);
    const workflows = (await readdir(".github/workflows"))
        .filter((name) => /\.ya?ml$/.test(name))
        .map((name) => join(".github/workflows", name));
    await run(join(bin, "actionlint"), [
        "-shellcheck",
        join(bin, "shellcheck"),
        ...workflows,
    ]);
} finally {
    await rm(bin, { recursive: true, force: true });
}
