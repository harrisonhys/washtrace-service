import type { Database } from "bun:sqlite";
import type { Logger } from "../../shared/logger.ts";
import { renderMessage, type SendResult, type WhatsAppAdapter } from "./adapter.ts";

const LEASE_MS = 60_000;
const BATCH = 20;
/** Delay before attempt n+1 after a transient failure (spec §15.2). */
const RETRY_DELAYS_MS = [10_000, 30_000, 120_000, 600_000];
const MAX_RETRY_AFTER_MS = 15 * 60_000;

interface Claimed {
  id: string;
  recipient_number: string;
  template_key: string;
  template_version: string;
  payload_json: string;
  attempts: number;
}

export interface Dispatcher {
  /** One poll cycle; returns how many notifications were processed. Exposed for tests. */
  tick(): Promise<number>;
  start(intervalMs?: number): void;
  /** Stop claiming and wait (bounded) for in-flight sends. */
  stop(timeoutMs?: number): Promise<void>;
}

export function createDispatcher(opts: {
  db: Database;
  adapter: WhatsAppAdapter;
  logger: Logger;
  maxAttempts: number;
  now?: () => number;
}): Dispatcher {
  const { db, adapter, logger } = opts;
  const now = opts.now ?? Date.now;
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<number> | null = null;
  let stopped = false;

  /** Expired leases: the previous attempt may have reached the provider (spec §15.2 step 8). */
  function recoverExpiredLeases(t: number) {
    const expired = db
      .query<{ id: string; attempts: number }, [number]>(
        "SELECT id, attempts FROM notifications WHERE state = 'processing' AND lease_until <= ?",
      )
      .all(t);
    for (const n of expired) {
      if (adapter.deduplicates && n.attempts < opts.maxAttempts) {
        db.query("UPDATE notifications SET state = 'pending', lease_until = NULL, next_attempt_at = ?, updated_at = ? WHERE id = ? AND state = 'processing'")
          .run(t, t, n.id);
      } else {
        db.query(
          "UPDATE notifications SET state = 'unknown', lease_until = NULL, last_error_code = 'LEASE_EXPIRED', updated_at = ? WHERE id = ? AND state = 'processing'",
        ).run(t, n.id);
      }
      db.query("UPDATE notification_attempts SET finished_at = ?, outcome = 'lease_expired' WHERE notification_id = ? AND finished_at IS NULL")
        .run(t, n.id);
    }
  }

  function claim(t: number): Claimed[] {
    return db
      .transaction(() => {
        recoverExpiredLeases(t);
        const rows = db
          .query<Claimed, [number, number]>(
            `SELECT id, recipient_number, template_key, template_version, payload_json, attempts
               FROM notifications WHERE state = 'pending' AND next_attempt_at <= ?
              ORDER BY next_attempt_at, id LIMIT ?`,
          )
          .all(t, BATCH);
        for (const r of rows) {
          db.query(
            "UPDATE notifications SET state = 'processing', attempts = attempts + 1, lease_until = ?, updated_at = ? WHERE id = ? AND state = 'pending'",
          ).run(t + LEASE_MS, t, r.id);
          db.query("INSERT INTO notification_attempts (id, notification_id, attempt_no, started_at) VALUES (?, ?, ?, ?)").run(
            crypto.randomUUID(),
            r.id,
            r.attempts + 1,
            t,
          );
          r.attempts += 1;
        }
        return rows;
      })
      .immediate();
  }

  function persist(n: Claimed, result: SendResult) {
    const t = now();
    db.transaction(() => {
      db.query(
        "UPDATE notification_attempts SET finished_at = ?, outcome = ?, http_status = ?, error_code = ? WHERE notification_id = ? AND attempt_no = ?",
      ).run(t, result.outcome, result.httpStatus, result.outcome === "accepted" ? null : result.errorCode, n.id, n.attempts);

      switch (result.outcome) {
        case "accepted":
          db.query(
            `UPDATE notifications SET state = 'accepted', accepted_at = ?, provider_message_id = ?, lease_until = NULL,
                    next_attempt_at = NULL, last_error_code = NULL, updated_at = ? WHERE id = ?`,
          ).run(t, result.providerMessageId, t, n.id);
          break;
        case "transient": {
          if (n.attempts >= opts.maxAttempts) {
            db.query("UPDATE notifications SET state = 'failed', lease_until = NULL, next_attempt_at = NULL, last_error_code = ?, updated_at = ? WHERE id = ?")
              .run(result.errorCode, t, n.id);
          } else {
            const base = RETRY_DELAYS_MS[Math.min(n.attempts - 1, RETRY_DELAYS_MS.length - 1)]!;
            const delay = result.retryAfterMs !== undefined ? Math.min(Math.max(result.retryAfterMs, base), MAX_RETRY_AFTER_MS) : base;
            db.query("UPDATE notifications SET state = 'pending', lease_until = NULL, next_attempt_at = ?, last_error_code = ?, updated_at = ? WHERE id = ?")
              .run(t + delay, result.errorCode, t, n.id);
          }
          break;
        }
        case "permanent":
          db.query("UPDATE notifications SET state = 'failed', lease_until = NULL, next_attempt_at = NULL, last_error_code = ?, updated_at = ? WHERE id = ?")
            .run(result.errorCode, t, n.id);
          break;
        case "ambiguous":
          // Provider may have accepted it; resend only when it deduplicates on our reference.
          if (adapter.deduplicates && n.attempts < opts.maxAttempts) {
            db.query("UPDATE notifications SET state = 'pending', lease_until = NULL, next_attempt_at = ?, last_error_code = ?, updated_at = ? WHERE id = ?")
              .run(t + RETRY_DELAYS_MS[0]!, result.errorCode, t, n.id);
          } else {
            db.query("UPDATE notifications SET state = 'unknown', lease_until = NULL, next_attempt_at = NULL, last_error_code = ?, updated_at = ? WHERE id = ?")
              .run(result.errorCode, t, n.id);
          }
          break;
      }
    }).immediate();
  }

  async function runOnce(): Promise<number> {
    const claimed = claim(now());
    // Provider I/O happens outside any SQLite transaction (spec §7.2).
    await Promise.all(
      claimed.map(async (n) => {
        let result: SendResult;
        try {
          const params = JSON.parse(n.payload_json) as Record<string, unknown>;
          result = await adapter.send({
            notificationId: n.id,
            recipient: n.recipient_number,
            templateKey: n.template_key,
            templateVersion: n.template_version,
            parameters: params,
            text: renderMessage(n.template_key, params),
          });
        } catch {
          result = { outcome: "ambiguous", errorCode: "ADAPTER_ERROR", httpStatus: null };
        }
        persist(n, result);
        logger.info("notification_attempt", { notification_id: n.id, attempt: n.attempts, outcome: result.outcome });
      }),
    );
    return claimed.length;
  }

  return {
    async tick() {
      if (running) return running;
      running = runOnce().finally(() => {
        running = null;
      });
      return running;
    },
    start(intervalMs = 1000) {
      if (timer) return;
      stopped = false;
      timer = setInterval(() => {
        if (!stopped && !running) {
          void this.tick().catch((e) => logger.error("dispatcher_error", { name: (e as Error)?.name }));
        }
      }, intervalMs);
    },
    async stop(timeoutMs = 20_000) {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      if (running) await Promise.race([running.catch(() => 0), Bun.sleep(timeoutMs)]);
    },
  };
}
