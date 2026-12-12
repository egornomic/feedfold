import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const desktop = process.argv[2] === "desktop";
const commands = desktop
    ? [
          ["client", "vite", "--host", "127.0.0.1"],
          ["desktop", process.execPath, "scripts/start-desktop-dev.mjs"],
      ]
    : [
          ["server", "npm", "run", "dev:server"],
          ["client", "npm", "run", "dev:client"],
      ];

const children = commands.map(([label, command, ...args]) => {
    const child = spawn(command, args, {
        detached: true,
        stdio: ["inherit", "pipe", "pipe"],
    });
    for (const [input, output] of [
        [child.stdout, process.stdout],
        [child.stderr, process.stderr],
    ]) {
        createInterface({ input }).on("line", (line) =>
            output.write(`[${label}] ${line}\n`),
        );
    }
    child.once("error", (error) => {
        console.error(error);
        shutdown(1);
    });
    child.once("exit", (code) => shutdown(code ?? 1));
    return child;
});

function shutdown(code) {
    if (process.exitCode !== undefined) {
        return;
    }
    process.exitCode = code;
    for (const { pid } of children) {
        if (pid) {
            try {
                process.kill(-pid, "SIGTERM");
            } catch (error) {
                if (error.code !== "ESRCH") {
                    throw error;
                }
            }
        }
    }
}

process.on("SIGINT", () => shutdown(130));
process.on("SIGTERM", () => shutdown(143));
