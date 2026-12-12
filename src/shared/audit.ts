import type { Database } from "bun:sqlite";

/** Appends an audit row. Call inside the same transaction as the audited mutation. Never pass secrets. */
export function audit(
  db: Database,
  e: {
    actorId: string | null;
    action: string;
    entityType: string;
    entityId: string;
    requestId?: string | null;
    reason?: string | null;
    metadata?: Record<string, unknown> | null;
    now: number;
  },
) {
  db.query(
    `INSERT INTO audit_logs (id, actor_user_id, action, entity_type, entity_id, request_id, occurred_at, reason, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    e.actorId,
    e.action,
    e.entityType,
    e.entityId,
    e.requestId ?? null,
    e.now,
    e.reason ?? null,
    e.metadata ? JSON.stringify(e.metadata) : null,
  );
}
