import type { FastifyInstance } from "fastify";
import { expect } from "vitest";

export function cookieFrom(setCookie: string | string[] | undefined): string {
  const value = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  const cookie = value?.split(";", 1)[0];
  if (!cookie) throw new Error("Expected a session cookie");
  return cookie;
}

export async function registerReader(app: FastifyInstance, username = "reader") {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { username, password: "reader-password" },
  });
  expect(response.statusCode).toBe(201);
  return cookieFrom(response.headers["set-cookie"]);
}
