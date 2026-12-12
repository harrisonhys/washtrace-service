import type { MiddlewareHandler } from "hono";
import { AppError } from "./errors.ts";
import type { AppEnv } from "./types.ts";

/**
 * In-memory fixed-window limiter keyed per user (spec §17.10). Single process only;
 * counters reset on restart, which is acceptable for the one-replica MVP.
 */
export function createRateLimiter(windowMs = 60_000) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  let lastSweep = Date.now();

  function hit(key: string, limit: number): number | null {
    const now = Date.now();
    if (now - lastSweep > windowMs) {
      for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
      lastSweep = now;
    }
    let b = buckets.get(key);
    if (!b || b.resetAt <= now) {
      b = { count: 0, resetAt: now + windowMs };
      buckets.set(key, b);
    }
    b.count++;
    return b.count > limit ? Math.ceil((b.resetAt - now) / 1000) : null;
  }

  /** `scope` names the bucket; `match` optionally restricts which requests count. */
  return (scope: string, limit: number, match?: (method: string, path: string) => boolean): MiddlewareHandler<AppEnv> =>
    async (c, next) => {
      if (match && !match(c.req.method, c.req.path)) return next();
      const retry = hit(`${scope}:${c.get("user").id}`, limit);
      if (retry !== null) throw new AppError("RATE_LIMITED", undefined, { "Retry-After": String(retry) });
      await next();
    };
}
