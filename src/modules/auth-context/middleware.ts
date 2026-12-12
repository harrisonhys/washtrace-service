import type { MiddlewareHandler } from "hono";
import { AppError } from "../../shared/errors.ts";
import type { AppEnv } from "../../shared/types.ts";
import type { Role } from "./app-users.repository.ts";
import type { AppUsersRepository } from "./app-users.repository.ts";
import type { AuthClient } from "./auth-client.ts";

const BEARER_RE = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;

/**
 * Validates the bearer token online via the existing auth service on every request
 * (no success cache, spec §5.2), then resolves the local app_user.
 */
export function requireAuth(auth: AuthClient, users: AppUsersRepository, issuer: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header("authorization");
    const match = header ? BEARER_RE.exec(header) : null;
    if (!match?.[1]) throw new AppError("UNAUTHENTICATED");

    const profile = await auth.me(match[1], c.get("requestId"));
    const user = users.resolve(issuer, profile.id, profile.name);
    if (user.status !== "active") throw new AppError("ACCOUNT_DISABLED");

    c.set("user", user);
    await next();
  };
}

export function requireRole(...roles: Role[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!roles.includes(c.get("user").role)) throw new AppError("FORBIDDEN");
    await next();
  };
}
