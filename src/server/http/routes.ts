import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { resourceId } from "../../shared/api/inputs.js";

export type UserId = (request: FastifyRequest) => number;

export function requireBrowserDevice(request: FastifyRequest): string {
    return z.uuid().parse(request.headers["x-feedfold-device"]);
}

export function browserDeviceId(request: FastifyRequest): string | null {
    return request.headers["x-feedfold-device"] === undefined
        ? null
        : requireBrowserDevice(request);
}

export const idParams = z.object({ id: z.coerce.number().pipe(resourceId) });

/**
 * Who may call an API route. Routes are account-only unless they declare otherwise:
 * "public" skips sign-in, and "recent-auth" also requires a recent sign-in.
 */
type RouteAccess = "public" | "account" | "recent-auth";

declare module "fastify" {
    interface FastifyContextConfig {
        access?: RouteAccess;
    }
}

export const publicRoute = { config: { access: "public" } } as const;
export const recentAuthRoute = { config: { access: "recent-auth" } } as const;
