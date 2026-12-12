import type { Database } from "bun:sqlite";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { createHash } from "node:crypto";
import { AppError } from "./errors.ts";
import { isUuid } from "./http.ts";
import type { AppEnv } from "./types.ts";

export interface IdempotencyRecord {
  request_hash: string;
  response_status: number;
  response_json: string | null;
}

/** Reads and validates the Idempotency-Key header (UUID, required). */
export function idempotencyKey(c: Context<AppEnv>): string {
  const key = c.req.header("idempotency-key");
  if (!key || !isUuid(key)) throw new AppError("VALIDATION_ERROR", { "Idempotency-Key": "Wajib UUID" });
  return key.toLowerCase();
}

/** Canonical JSON (sorted keys) so key order does not change the hash (spec §13). */
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

export const requestHash = (operation: string, actorId: string, body: unknown) =>
  createHash("sha256").update(`${operation}\n${actorId}\n${canonical(body)}`).digest("hex");

export interface MutationResult<T> {
  status: ContentfulStatusCode;
  data: T;
}

export function createIdempotencyStore(db: Database, retentionDays: number) {
  const find = db.query<IdempotencyRecord, [string, string, string, number]>(
    `SELECT request_hash, response_status, response_json FROM idempotency_records
     WHERE actor_user_id = ? AND operation = ? AND key = ? AND expires_at > ?`,
  );
  const insert = db.query(
    `INSERT INTO idempotency_records
       (id, actor_user_id, operation, key, request_hash, response_status, response_json, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const purgeExpired = db.query("DELETE FROM idempotency_records WHERE actor_user_id = ? AND operation = ? AND key = ? AND expires_at <= ?");

  const store = {
    find(actorId: string, operation: string, key: string): IdempotencyRecord | null {
      return find.get(actorId, operation, key, Date.now());
    },
    /** Must be called inside the same transaction as the business mutation. */
    save(actorId: string, operation: string, key: string, hash: string, status: number, responseJson: string | null) {
      const now = Date.now();
      purgeExpired.run(actorId, operation, key, now);
      insert.run(crypto.randomUUID(), actorId, operation, key, hash, status, responseJson, now, now + retentionDays * 86_400_000);
    },

    /**
     * Runs `mutate` in one IMMEDIATE transaction together with the idempotency lookup and save
     * (spec §13). Same key + same payload replays the stored success; different payload → 409.
     * Errors thrown by `mutate` roll everything back and are not stored.
     */
    execute<T>(
      c: Context<AppEnv>,
      operation: string,
      body: unknown,
      mutate: () => MutationResult<T>,
    ): Response {
      const key = idempotencyKey(c);
      const actorId = c.get("user").id;
      const hash = requestHash(operation, actorId, body);

      const outcome = db
        .transaction((): { replay: boolean; status: ContentfulStatusCode; data: unknown } => {
          const existing = find.get(actorId, operation, key, Date.now());
          if (existing) {
            if (existing.request_hash !== hash) throw new AppError("IDEMPOTENCY_KEY_REUSED");
            return {
              replay: true,
              status: existing.response_status as ContentfulStatusCode,
              data: existing.response_json === null ? null : JSON.parse(existing.response_json),
            };
          }
          const result = mutate();
          store.save(actorId, operation, key, hash, result.status, JSON.stringify(result.data));
          return { replay: false, ...result };
        })
        .immediate();

      if (outcome.replay) c.header("X-Idempotent-Replay", "true");
      return c.json({ data: outcome.data, request_id: c.get("requestId") }, outcome.status);
    },
  };
  return store;
}

export type IdempotencyStore = ReturnType<typeof createIdempotencyStore>;
