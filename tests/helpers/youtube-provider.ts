import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { getGlobalDispatcher, Pool, setGlobalDispatcher } from "undici";
import { beforeAll, type TestContext } from "vitest";
import { currentTest } from "./resources.js";
import { refreshToken } from "./youtube.js";

// Only route Google API requests to the local publisher. A suite may use
// one shared provider or start a separate provider for each concurrent test.
const providers = new Map<TestContext | undefined, Pool>();
beforeAll(() => {
  const previous = getGlobalDispatcher();
  const local = previous.compose((dispatch) => (options, handler) => {
    const origin = options.origin && new URL(options.origin).origin;
    if (origin !== "https://oauth2.googleapis.com" && origin !== "https://www.googleapis.com") {
      return dispatch(options, handler);
    }
    const provider = providers.get(currentTest()) ?? providers.get(undefined);
    if (!provider) throw new Error("Missing local YouTube provider");
    return provider.dispatch(options, handler);
  });
  setGlobalDispatcher(local);
  return () => setGlobalDispatcher(previous);
});

export async function startRevocationProvider(onRevoke?: () => void | Promise<void>) {
  return startYouTubeProvider(async (request, response) => {
    const body = new URLSearchParams(await text(request));
    if (
      request.method === "POST" &&
      request.url === "/revoke" &&
      body.get("token") === refreshToken
    ) {
      await onRevoke?.();
      response.end("{}");
    } else {
      response.writeHead(400).end(JSON.stringify({ error: "invalid_request" }));
    }
  });
}

export async function startYouTubeProvider(handler: RequestListener) {
  const provider = createServer(handler);
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const test = currentTest();
  const client = new Pool(`http://127.0.0.1:${(provider.address() as AddressInfo).port}`);
  providers.set(test, client);
  return async () => {
    providers.delete(test);
    await client.close();
    await provider[Symbol.asyncDispose]();
  };
}
