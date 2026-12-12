import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { openDatabase } from "../src/db/connection.ts";
import { migrate } from "../src/db/migrate.ts";
import type { AuthClient, AuthProfile } from "../src/modules/auth-context/auth-client.ts";
import { AppError, type ErrorCode } from "../src/shared/errors.ts";
import { createLogger } from "../src/shared/logger.ts";

export const ISSUER = "https://auth.test";

/** Fake auth service: token string → profile or error code. */
export class FakeAuth implements AuthClient {
  tokens = new Map<string, AuthProfile | ErrorCode>();
  readyValue = true;
  async me(token: string): Promise<AuthProfile> {
    const v = this.tokens.get(token);
    if (v === undefined) throw new AppError("UNAUTHENTICATED");
    if (typeof v === "string") throw new AppError(v);
    return v;
  }
  async ready() {
    return this.readyValue;
  }
}

export function setup(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "washtrace-test-"));
  const cfg = loadConfig({
    APP_ENV: "test",
    DATABASE_PATH: join(dir, "test.sqlite"),
    AUTH_BASE_URL: "https://auth.test",
    AUTH_ISSUER: ISSUER,
    LOG_LEVEL: "error",
    ...env,
  });
  const db = openDatabase(cfg.DATABASE_PATH);
  migrate(db);
  const auth = new FakeAuth();
  const app = createApp({ cfg, db, auth, logger: createLogger("error", "test") });

  const request = (path: string, init: RequestInit & { token?: string; json?: unknown } = {}) => {
    const headers = new Headers(init.headers);
    if (init.token) headers.set("Authorization", `Bearer ${init.token}`);
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(init.json);
    }
    return app.request(path, { ...init, headers, body });
  };

  return {
    db,
    auth,
    request,
    cleanup() {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export type T = ReturnType<typeof setup>;

export const newKey = () => crypto.randomUUID();

/** Registers a token for an auth identity, creates the app_user via GET /me, then sets its role. */
export async function asRole(t: T, token: string, authId: string, role: string, extra: { shift?: string; station?: string } = {}) {
  t.auth.tokens.set(token, { id: authId, name: token });
  await t.request("/api/v1/me", { token });
  t.db
    .query("UPDATE app_users SET role = ?, shift = ?, station = ? WHERE auth_user_id = ?")
    .run(role, extra.shift ?? null, extra.station ?? null, authId);
  return t.db.query<{ id: string }, [string]>("SELECT id FROM app_users WHERE auth_user_id = ?").get(authId)!.id;
}

export function orderBody(over: Record<string, unknown> = {}) {
  return {
    customer_name: "Gissele",
    whatsapp_number: "081234567890",
    whatsapp_opt_in: true,
    weight_grams: 3000,
    service_id: "cuci_setrika",
    estimated_ready_at: new Date(Date.now() + 86_400_000).toISOString(),
    notes: "Noda saus di kerah",
    total_rupiah: 24000,
    pricing_note: null,
    ...over,
  };
}

export async function post(t: T, path: string, token: string, json: unknown, key: string | null = newKey()) {
  const res = await t.request(path, { method: "POST", token, json, headers: key ? { "Idempotency-Key": key } : {} });
  return { res, body: (await res.json()) as any };
}

export async function get(t: T, path: string, token: string) {
  const res = await t.request(path, { token });
  return { res, body: (await res.json()) as any };
}
