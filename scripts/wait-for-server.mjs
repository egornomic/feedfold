import { setTimeout } from "node:timers/promises";

export async function serverIsReady(url, deadline) {
    const timeout = AbortSignal.timeout(1_500);
    try {
        const response = await fetch(url, {
            signal: deadline ? AbortSignal.any([timeout, deadline]) : timeout,
        });
        await response.body?.cancel();
        return response.ok;
    } catch {
        return false;
    }
}

export async function waitForServer(url, name) {
    const deadline = AbortSignal.timeout(30_000);
    while (!(await serverIsReady(url, deadline))) {
        if (deadline.aborted) {
            console.error(`${name} did not become ready within 30 seconds.`);
            process.exit(1);
        }
        await setTimeout(100);
    }
}

if (import.meta.main) {
    const apiOrigin =
        process.env.FEEDFOLD_DEV_API_ORIGIN ?? "http://127.0.0.1:43001";
    await waitForServer(new URL("/health", apiOrigin), "API");
    console.log("API ready");
}
