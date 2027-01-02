import type { FastifyInstance } from "fastify";
import { expect } from "vitest";
import type { AppDatabase } from "../../src/server/database.js";
import { type AuthOptions, AuthService } from "../../src/server/features/auth/service.js";

export function createTestAuth(database: AppDatabase, options?: AuthOptions) {
  return new AuthService(database.auth, database.requestLimits, options);
}

export async function registerTwoReaders(database: AppDatabase) {
  const authService = createTestAuth(database, { maxAccounts: 100 });
  const reader = await authService.register("reader", "reader-password");
  const partner = await authService.register("partner", "partner-password");
  if (!reader || !partner) throw new Error("Expected test accounts");
  return { authService, reader, partner };
}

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
