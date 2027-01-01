import { createApiClient } from "../../src/client/api/api-client.js";
import { ApiError } from "../../src/client/api/api-contract.js";
import { browserRuntime } from "../../src/client/api/browser-api.js";
import { cookieFrom } from "./session.js";

export function webReader(origin: string, cookie = "") {
  const runtime = browserRuntime(async <T>(path: string, init?: RequestInit): Promise<T> => {
    const headers = new Headers(init?.headers);
    if (cookie) headers.set("cookie", cookie);
    if (init?.body) headers.set("content-type", "application/json");
    const response = await fetch(origin + path, { ...init, headers });
    const nextCookie = response.headers.get("set-cookie");
    if (nextCookie) cookie = cookieFrom(nextCookie);
    if (!response.ok) {
      const error = (await response.json()) as { error: string; code?: string };
      throw new ApiError(error.error, response.status, error.code);
    }
    return response.status === 204 ? (undefined as T) : response.json();
  });
  return createApiClient(runtime);
}
