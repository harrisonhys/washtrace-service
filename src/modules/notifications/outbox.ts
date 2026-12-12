import type { Database } from "bun:sqlite";

export type NotificationEvent = "order_diterima" | "status_berubah" | "siap_diambil" | "selesai";
export type NotificationState = "pending" | "skipped";

/**
 * Inserts one logical notification for a committed status log (spec §15). Must run inside the
 * business transaction. The dispatcher (phase 4) picks up `pending` rows.
 */
export function enqueueNotification(
  db: Database,
  args: {
    orderId: string;
    statusLogId: string;
    event: NotificationEvent;
    recipient: string;
    optedIn: boolean;
    providerEnabled: boolean;
    payload: Record<string, unknown>;
    now: number;
  },
): NotificationState {
  const skipReason = !args.optedIn ? "NO_OPT_IN" : !args.providerEnabled ? "PROVIDER_DISABLED" : null;
  const state: NotificationState = skipReason ? "skipped" : "pending";
  db.query(
    `INSERT INTO notifications
       (id, order_id, status_log_id, event_type, recipient_number, template_key, template_version, payload_json,
        state, attempts, next_attempt_at, last_error_code, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, '1', ?, ?, 0, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    args.orderId,
    args.statusLogId,
    args.event,
    args.recipient,
    args.event,
    JSON.stringify(args.payload),
    state,
    skipReason ? null : args.now,
    skipReason,
    args.now,
    args.now,
  );
  return state;
}
