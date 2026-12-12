import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { schemaUpToDate } from "../../db/migrate.ts";
import type { AppEnv } from "../../shared/types.ts";
import type { AuthClient } from "../auth-context/auth-client.ts";

const AUTH_PROBE_MAX_AGE_MS = 15_000;

export function healthRoutes(db: Database, auth: AuthClient) {
  const r = new Hono<AppEnv>();
  let authProbe: { ok: boolean; at: number } | null = null;
  let inflight: Promise<boolean> | null = null;

  async function authReady(): Promise<boolean> {
    if (authProbe && Date.now() - authProbe.at < AUTH_PROBE_MAX_AGE_MS) return authProbe.ok;
    inflight ??= auth.ready().then((okay) => {
      authProbe = { ok: okay, at: Date.now() };
      inflight = null;
      return okay;
    });
    return inflight;
  }

  // Process only; no DB/auth/WhatsApp calls (spec §11.14).
  r.get("/live", (c) => c.json({ data: { status: "ok" }, request_id: c.get("requestId") }));

  r.get("/ready", async (c) => {
    let dbOk = false;
    try {
      db.query("SELECT 1").get();
      dbOk = schemaUpToDate(db);
    } catch {}
    const ready = dbOk && (await authReady());
    return c.json(
      { data: { status: ready ? "ready" : "not_ready" }, request_id: c.get("requestId") },
      ready ? 200 : 503,
    );
  });

  return r;
}
