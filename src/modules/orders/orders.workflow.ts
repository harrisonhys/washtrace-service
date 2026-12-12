import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import { audit } from "../../shared/audit.ts";
import { AppError } from "../../shared/errors.ts";
import { iso, isUuid, readJson } from "../../shared/http.ts";
import type { IdempotencyStore } from "../../shared/idempotency.ts";
import type { AppEnv } from "../../shared/types.ts";
import type { AppUser } from "../auth-context/app-users.repository.ts";
import { requireRole } from "../auth-context/middleware.ts";
import { enqueueNotification, type NotificationEvent } from "../notifications/outbox.ts";
import { ORDER_STATUSES, findOrderById, serializeOrderSummary, type OrderRow, type OrderStatus } from "./orders.repository.ts";
import { expectedVersion } from "./orders.schemas.ts";
import { STATUS_LABELS, nextActionFor, nextStatus } from "./workflow.ts";

const transitionSchema = z.strictObject({
  to_status: z.enum(ORDER_STATUSES),
  expected_version: expectedVersion,
  note: z
    .string()
    .transform((s) => s.trim())
    .pipe(z.string().min(1).max(500))
    .nullable()
    .optional()
    .transform((v) => v ?? null),
});

const completionSchema = z.strictObject({ expected_version: expectedVersion });

function orderIdParam(raw: string): string {
  if (!isUuid(raw)) throw new AppError("ORDER_NOT_FOUND");
  return raw.toLowerCase();
}

/**
 * Applies one status step inside the caller's IMMEDIATE transaction (spec §7.2):
 * conditional update on version, append-only log, and one logical notification.
 */
function applyStatusChange(
  db: Database,
  order: OrderRow,
  to: OrderStatus,
  actor: AppUser,
  note: string | null,
  notificationsEnabled: boolean,
  now: number,
) {
  const newVersion = order.version + 1;
  const assign = order.status === "diterima" && to === "dicuci" && order.assigned_staff_id === null;
  const completing = to === "selesai";

  const res = db
    .query(
      `UPDATE orders SET
         status = ?, version = ?, updated_at = ?,
         assigned_staff_id = CASE WHEN ? THEN ? ELSE assigned_staff_id END,
         assigned_at       = CASE WHEN ? THEN ? ELSE assigned_at END,
         assigned_shift    = CASE WHEN ? THEN ? ELSE assigned_shift END,
         assigned_station  = CASE WHEN ? THEN ? ELSE assigned_station END,
         completed_at      = CASE WHEN ? THEN ? ELSE completed_at END,
         completed_by      = CASE WHEN ? THEN ? ELSE completed_by END
       WHERE id = ? AND version = ? AND status = ?`,
    )
    .run(
      to,
      newVersion,
      now,
      assign,
      actor.id,
      assign,
      now,
      assign,
      actor.shift,
      assign,
      actor.station,
      completing,
      now,
      completing,
      actor.id,
      order.id,
      order.version,
      order.status,
    );
  if (res.changes !== 1) throw new AppError("ORDER_VERSION_CONFLICT");

  const logId = crypto.randomUUID();
  db.query(
    `INSERT INTO order_status_logs (id, order_id, sequence_no, from_status, to_status, changed_by, changed_at, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(logId, order.id, newVersion, order.status, to, actor.id, now, note);

  // One status log → exactly one logical notification (spec §15.1).
  const event: NotificationEvent = to === "selesai" ? "selesai" : to === "siap_diambil" ? "siap_diambil" : "status_berubah";
  const notificationState = enqueueNotification(db, {
    orderId: order.id,
    statusLogId: logId,
    event,
    recipient: order.whatsapp_number,
    optedIn: order.whatsapp_opt_in_at !== null,
    providerEnabled: notificationsEnabled,
    payload: { order_number: order.order_number, status: to, status_label: STATUS_LABELS[to], service_name: order.service_name },
    now,
  });
  return { notificationState };
}

/** Common pre-checks: finalized → version → (caller-specific) transition validity. */
function loadForMutation(db: Database, id: string, expected: number): OrderRow {
  const order = findOrderById(db, id);
  if (!order) throw new AppError("ORDER_NOT_FOUND");
  if (order.status === "selesai") throw new AppError("ORDER_FINALIZED");
  if (order.version !== expected) throw new AppError("ORDER_VERSION_CONFLICT");
  return order;
}

export function ordersWorkflowRoutes(deps: { db: Database; idempotency: IdempotencyStore; notificationsEnabled: boolean }) {
  const { db, idempotency } = deps;
  const r = new Hono<AppEnv>();

  // ---------------------------------------------------------------- POST /orders/:id/transitions (spec §11.9)
  r.post("/:id/transitions", requireRole("operational"), async (c) => {
    const body = await readJson(c, transitionSchema);
    const id = orderIdParam(c.req.param("id"));
    const actor = c.get("user");

    return idempotency.execute(c, `POST /orders/${id}/transitions`, body, () => {
      const order = loadForMutation(db, id, body.expected_version);
      const next = nextStatus(order);
      // `selesai` is only reachable through /completion.
      if (body.to_status === "selesai" || next === "selesai" || body.to_status !== next) {
        throw new AppError("INVALID_STATUS_TRANSITION");
      }
      const now = Date.now();
      const { notificationState } = applyStatusChange(db, order, body.to_status, actor, body.note, deps.notificationsEnabled, now);
      const updated = findOrderById(db, id)!;
      return {
        status: 200,
        data: { order: serializeOrderSummary(updated), next_action: nextActionFor(actor.role, updated), notification_state: notificationState },
      };
    });
  });

  // ---------------------------------------------------------------- POST /orders/:id/completion (spec §11.10)
  r.post("/:id/completion", requireRole("cashier", "operational"), async (c) => {
    const body = await readJson(c, completionSchema);
    const id = orderIdParam(c.req.param("id"));
    const actor = c.get("user");

    return idempotency.execute(c, `POST /orders/${id}/completion`, body, () => {
      const order = loadForMutation(db, id, body.expected_version);
      if (order.status !== "siap_diambil") throw new AppError("INVALID_STATUS_TRANSITION");
      const now = Date.now();
      const { notificationState } = applyStatusChange(db, order, "selesai", actor, null, deps.notificationsEnabled, now);
      audit(db, {
        actorId: actor.id,
        action: "order.completed",
        entityType: "order",
        entityId: id,
        requestId: c.get("requestId"),
        // Completion never settles payment; unpaid completions are visible as outstanding (spec §8.2).
        metadata: { payment_status: order.payment_status },
        now,
      });
      const updated = findOrderById(db, id)!;
      return {
        status: 200,
        data: {
          order: { ...serializeOrderSummary(updated), completed_at: iso(updated.completed_at) },
          notification_state: notificationState,
        },
      };
    });
  });

  // ---------------------------------------------------------------- POST /orders/:id/payment (spec §11.12)
  const paymentSchema = z
    .strictObject({
      amount_rupiah: z.number().int().min(0).max(1_000_000_000),
      method: z.enum(["cash", "manual_transfer"]),
      reference: z
        .string()
        .transform((s) => s.trim())
        .pipe(z.string().min(1).max(100))
        .nullable()
        .optional()
        .transform((v) => v ?? null),
      expected_version: expectedVersion,
    })
    .superRefine((v, ctx) => {
      if (v.method === "manual_transfer" && v.reference === null) {
        ctx.addIssue({ code: "custom", path: ["reference"], message: "Wajib untuk manual_transfer" });
      }
    });

  r.post("/:id/payment", requireRole("cashier"), async (c) => {
    const body = await readJson(c, paymentSchema);
    const id = orderIdParam(c.req.param("id"));
    const actor = c.get("user");

    return idempotency.execute(c, `POST /orders/${id}/payment`, body, () => {
      const order = findOrderById(db, id);
      if (!order) throw new AppError("ORDER_NOT_FOUND");
      if (order.status === "selesai") throw new AppError("ORDER_FINALIZED");
      if (order.payment_status === "lunas") throw new AppError("PAYMENT_ALREADY_RECORDED");
      if (order.version !== body.expected_version) throw new AppError("ORDER_VERSION_CONFLICT");
      if (body.amount_rupiah !== order.total_rupiah) throw new AppError("PAYMENT_AMOUNT_MISMATCH");

      const now = Date.now();
      const paymentId = crypto.randomUUID();
      try {
        db.query(
          `INSERT INTO payments (id, order_id, amount_rupiah, method, reference, paid_at, recorded_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(paymentId, id, body.amount_rupiah, body.method, body.reference, now, actor.id, now);
      } catch (e) {
        if (String(e).includes("UNIQUE constraint failed: payments.order_id")) throw new AppError("PAYMENT_ALREADY_RECORDED");
        throw e;
      }
      const res = db
        .query(
          `UPDATE orders SET payment_status = 'lunas', version = version + 1, updated_at = ?
            WHERE id = ? AND version = ? AND status <> 'selesai'`,
        )
        .run(now, id, body.expected_version);
      if (res.changes !== 1) throw new AppError("ORDER_VERSION_CONFLICT");

      audit(db, {
        actorId: actor.id,
        action: "payment.recorded",
        entityType: "order",
        entityId: id,
        requestId: c.get("requestId"),
        metadata: { payment_id: paymentId, amount_rupiah: body.amount_rupiah, method: body.method },
        now,
      });
      const updated = findOrderById(db, id)!;
      return {
        status: 201,
        data: {
          payment: { id: paymentId, amount_rupiah: body.amount_rupiah, method: body.method, reference: body.reference, paid_at: iso(now) },
          order: { id, payment_status: updated.payment_status, version: updated.version },
        },
      };
    });
  });

  return r;
}
