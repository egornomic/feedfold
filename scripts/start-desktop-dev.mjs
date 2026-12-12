import { spawn } from "node:child_process";
import { waitForServer } from "./wait-for-server.mjs";

const url = `http://127.0.0.1:${process.env.FEEDFOLD_DEV_PORT ?? "45173"}/`;
await waitForServer(url, "The desktop renderer");

const desktop = spawn(process.execPath, ["scripts/run-desktop.mjs"], {
    cwd: process.cwd(),
    env: { ...process.env, FEEDFOLD_DESKTOP_DEV_URL: url },
    stdio: "inherit",
});

desktop.once("error", (error) => {
    console.error(error);
    process.exit(1);
});
desktop.once("exit", (code, signal) => {
    if (signal) {
        process.kill(process.pid, signal);
    } else {
        process.exit(code ?? 0);
    }
});
