import type { MiddlewareHandler } from "hono";
import { AppError } from "../../shared/errors.ts";
import type { AppEnv } from "../../shared/types.ts";
import type { Role } from "./app-users.repository.ts";
import type { AppUsersRepository } from "./app-users.repository.ts";
import { verifyGoogleToken } from "./google.ts";
import type { Database } from "bun:sqlite";
import type { AuthClient } from "./auth-client.ts";

const BEARER_RE = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;

/**
 * Validates the bearer token online via the existing auth service on every request
 * (no success cache, spec §5.2), then resolves the local app_user.
 */
export function requireAuth(auth: AuthClient, users: AppUsersRepository, issuer: string, db: Database, googleClientId: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header("authorization");
    const google = header?.match(/^Google ([A-Za-z0-9._-]+)$/);
    if (google?.[1]) {
      const profile = await verifyGoogleToken(google[1], googleClientId);
      const email = profile.email.toLowerCase();
      const user = db.transaction(() => {
        const resolved = users.resolve("https://accounts.google.com", profile.sub, profile.name ?? null);
        const previous = db.query<{email: string}, [string]>("SELECT email FROM google_users WHERE user_id = ?").get(resolved.id);
        if (previous?.email === "wastraceowner@gmail.com" && email !== previous.email && resolved.role === "owner") {
          db.query("UPDATE app_users SET role = 'customer', updated_at = ? WHERE id = ?").run(Date.now(), resolved.id);
        }
        db.query("INSERT INTO google_users (user_id, email, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, updated_at = excluded.updated_at").run(resolved.id, email, Date.now());
        if (email === "wastraceowner@gmail.com" && resolved.role !== "owner") {
          db.query("UPDATE app_users SET role = 'owner', updated_at = ? WHERE id = ?").run(Date.now(), resolved.id);
        }
        return users.findById(resolved.id)!;
      }).immediate();
      if (user.status !== "active") throw new AppError("ACCOUNT_DISABLED");
      c.set("user", user);
      await next();
      return;
    }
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
