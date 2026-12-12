import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { AppError } from "../../shared/errors.ts";
import { iso, ok } from "../../shared/http.ts";
import type { AppEnv } from "../../shared/types.ts";
import { loadVisibleOrder } from "../orders/orders.read.ts";

interface NotificationRow {
  id: string;
  event_type: string;
  recipient_number: string;
  state: string;
  attempts: number;
  last_error_code: string | null;
  created_at: number;
  accepted_at: number | null;
  sent_at: number | null;
  delivered_at: number | null;
}

/** "+6281234567890" → "+62812****7890" */
const maskPhone = (p: string) => (p.length > 10 ? `${p.slice(0, 6)}${"*".repeat(p.length - 10)}${p.slice(-4)}` : "****");

/** GET /orders/:id/notification-status (spec §11, FR-22). cashier/owner: all; customer: own, redacted. */
export function notificationStatusRoutes(db: Database, providerEnabled: boolean) {
  const r = new Hono<AppEnv>();
  r.get("/:id/notification-status", (c) => {
    const user = c.get("user");
    if (user.role === "operational") throw new AppError("FORBIDDEN");
    const order = loadVisibleOrder(db, c.req.param("id"), user);
    const staff = user.role !== "customer";
    const rows = db
      .query<NotificationRow, [string]>(
        `SELECT id, event_type, recipient_number, state, attempts, last_error_code, created_at, accepted_at, sent_at, delivered_at
           FROM notifications WHERE order_id = ? ORDER BY created_at, id`,
      )
      .all(order.id);

    const optedIn = order.whatsapp_opt_in_at !== null;
    return ok(c, {
      order_id: order.id,
      // "enabled" means configured and opted in, never proof that every message arrived (spec §15.3).
      indicator: !providerEnabled ? "disabled" : optedIn ? "enabled" : "no_opt_in",
      whatsapp_opt_in: optedIn,
      provider_enabled: providerEnabled,
      ...(staff ? { recipient: maskPhone(order.whatsapp_number) } : {}),
      items: rows.map((n) => ({
        id: n.id,
        event_type: n.event_type,
        state: n.state,
        created_at: iso(n.created_at),
        accepted_at: iso(n.accepted_at),
        sent_at: iso(n.sent_at),
        delivered_at: iso(n.delivered_at),
        ...(staff ? { attempts: n.attempts, last_error_code: n.last_error_code } : {}),
      })),
    });
  });
  return r;
}
