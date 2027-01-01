import { createApiClient } from "../../src/client/api/api-client.js";
import { browserRuntime } from "../../src/client/api/browser-api.js";
import { cookieFrom } from "./session.js";

export function webReader(origin: string, cookie = "") {
  const runtime = browserRuntime(async (path, init) => {
    const headers = new Headers(init.headers);
    if (cookie) headers.set("cookie", cookie);
    const response = await fetch(origin + path, { ...init, headers });
    const nextCookie = response.headers.get("set-cookie");
    if (nextCookie) cookie = cookieFrom(nextCookie);
    return response;
  });
  return createApiClient(runtime);
}
