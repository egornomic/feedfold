import type { FastifyInstance } from "fastify";
import { onTestFinished } from "vitest";

// Hold the real response after the server has committed the change. Installing
// a browser route on an open page can miss the next request.
export function installResponseDelay(app: FastifyInstance) {
  let delay: ((url: string, status: number) => Promise<void> | undefined) | undefined;
  app.addHook("onSend", async (request, reply, payload) => {
    if (delay) await delay(request.url, reply.statusCode);
    return payload;
  });

  return (endpoint: string | RegExp) => {
    const ready = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    delay = (url, status) => {
      if (typeof endpoint === "string" ? url !== endpoint : !endpoint.test(url)) return;
      delay = undefined;
      ready.resolve(status);
      return release.promise;
    };
    onTestFinished(() => {
      delay = undefined;
      release.resolve();
    });
    return { ready: ready.promise, release: release.resolve };
  };
}
