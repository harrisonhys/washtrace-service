import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { audit } from "../../shared/audit.ts";
import { AppError } from "../../shared/errors.ts";
import { iso, isUuid, ok, readJson } from "../../shared/http.ts";
import type { IdempotencyStore } from "../../shared/idempotency.ts";
import type { AppEnv } from "../../shared/types.ts";
import { requireRole } from "../auth-context/middleware.ts";
import { consumeLinkCode } from "../customer-links/link-codes.ts";
import { enqueueNotification } from "../notifications/outbox.ts";
import {
  findOrderById,
  formatOrderNumber,
  serializeLabel,
  serializeOrderSummary,
  type OrderRow,
} from "./orders.repository.ts";
import { createOrderSchema, customerLinkSchema, estimateError, printEventSchema } from "./orders.schemas.ts";

interface ServiceRow {
  id: string;
  name: string;
  workflow_json: string;
  config_version: number;
  active: number;
}

export function ordersRoutes(deps: { db: Database; idempotency: IdempotencyStore; notificationsEnabled: boolean }) {
  const { db, idempotency } = deps;
  const r = new Hono<AppEnv>();

  /** Loads an order or 404. Non-UUID ids are treated as not found. */
  const loadOrder = (id: string): OrderRow => {
    const order = isUuid(id) ? findOrderById(db, id.toLowerCase()) : null;
    if (!order) throw new AppError("ORDER_NOT_FOUND");
    return order;
  };

  // ---------------------------------------------------------------- POST /orders (spec §11.4)
  r.post("/", requireRole("cashier"), async (c) => {
    const body = await readJson(c, createOrderSchema);
    const cashier = c.get("user");

    return idempotency.execute(c, "POST /orders", body, () => {
      const now = Date.now();
      const estErr = estimateError(body.estimated_ready_at, now);
      if (estErr) throw new AppError("VALIDATION_ERROR", { estimated_ready_at: estErr });

      const service = db
        .query<ServiceRow, [string]>("SELECT id, name, workflow_json, config_version, active FROM services WHERE id = ?")
        .get(body.service_id);
      if (!service || service.active !== 1) throw new AppError("SERVICE_NOT_FOUND");

      const orderId = crypto.randomUUID();
      const seq = Number(db.query("INSERT INTO order_number_sequence DEFAULT VALUES").run().lastInsertRowid);
      const orderNumber = formatOrderNumber(seq);

      db.query(
        `INSERT INTO orders (
           id, order_number, sequence_id, customer_user_id, customer_name, whatsapp_number,
           whatsapp_opt_in_at, whatsapp_opt_in_recorded_by, service_id, service_name, workflow_json,
           service_config_version, weight_grams, notes, pricing_mode, pricing_note, total_rupiah, currency,
           payment_status, status, estimated_ready_at, created_by, created_at, updated_at, version)
         VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, 'IDR',
                 'belum_lunas', 'diterima', ?, ?, ?, ?, 1)`,
      ).run(
        orderId,
        orderNumber,
        seq,
        body.customer_name,
        body.whatsapp_number,
        body.whatsapp_opt_in ? now : null,
        body.whatsapp_opt_in ? cashier.id : null,
        service.id,
        service.name,
        service.workflow_json, // snapshot (spec §7.1)
        service.config_version,
        body.weight_grams,
        body.notes,
        body.pricing_note,
        body.total_rupiah,
        body.estimated_ready_at,
        cashier.id,
        now,
        now,
      );

      // Link code is consumed in the same transaction; invalid code fails the whole create.
      let linkedTo: string | null = null;
      if (body.customer_link_code) {
        linkedTo = consumeLinkCode(db, body.customer_link_code, orderId, now);
        db.query("UPDATE orders SET customer_user_id = ? WHERE id = ?").run(linkedTo, orderId);
      }

      const logId = crypto.randomUUID();
      db.query(
        `INSERT INTO order_status_logs (id, order_id, sequence_no, from_status, to_status, changed_by, changed_at)
         VALUES (?, ?, 1, NULL, 'diterima', ?, ?)`,
      ).run(logId, orderId, cashier.id, now);

      const notificationState = enqueueNotification(db, {
        orderId,
        statusLogId: logId,
        event: "order_diterima",
        recipient: body.whatsapp_number,
        optedIn: body.whatsapp_opt_in,
        providerEnabled: deps.notificationsEnabled,
        payload: { order_number: orderNumber, service_name: service.name, estimated_ready_at: iso(body.estimated_ready_at) },
        now,
      });

      audit(db, {
        actorId: cashier.id,
        action: "order.created",
        entityType: "order",
        entityId: orderId,
        requestId: c.get("requestId"),
        metadata: { order_number: orderNumber, service_id: service.id, customer_linked: linkedTo !== null },
        now,
      });
      if (linkedTo) {
        audit(db, {
          actorId: cashier.id,
          action: "customer_link.bound",
          entityType: "order",
          entityId: orderId,
          requestId: c.get("requestId"),
          metadata: { customer_user_id: linkedTo, via: "create" },
          now,
        });
      }

      const order = findOrderById(db, orderId)!;
      return {
        status: 201,
        data: {
          order: serializeOrderSummary(order),
          label: { qr_payload: orderNumber, order_number: orderNumber },
          notification_state: notificationState,
        },
      };
    });
  });

  // ---------------------------------------------------------------- GET /orders/:id/label (spec §11.7)
  r.get("/:id/label", requireRole("cashier"), (c) => ok(c, serializeLabel(loadOrder(c.req.param("id")))));

  // ---------------------------------------------------------------- POST /orders/:id/print-events
  r.post("/:id/print-events", requireRole("cashier"), async (c) => {
    const body = await readJson(c, printEventSchema);
    const order = loadOrder(c.req.param("id"));
    const actor = c.get("user");

    return idempotency.execute(c, `POST /orders/${order.id}/print-events`, body, () => {
      const now = Date.now();
      const eventId = crypto.randomUUID();
      // A client report, not proof of a physical print (spec §11.7).
      db.query(
        `INSERT INTO audit_logs (id, actor_user_id, action, entity_type, entity_id, request_id, occurred_at, metadata_json)
         VALUES (?, ?, ?, 'order', ?, ?, ?, ?)`,
      ).run(
        eventId,
        actor.id,
        body.outcome === "printed" ? "label.printed" : "label.print_failed",
        order.id,
        c.get("requestId"),
        now,
        JSON.stringify({ order_number: order.order_number, device_label: body.device_label, label_version: 1 }),
      );
      return {
        status: 201,
        data: { id: eventId, order_id: order.id, outcome: body.outcome, device_label: body.device_label, recorded_at: iso(now) },
      };
    });
  });

  // ---------------------------------------------------------------- POST /orders/:id/customer-link (spec §11.11)
  r.post("/:id/customer-link", requireRole("cashier"), async (c) => {
    const body = await readJson(c, customerLinkSchema);
    const id = c.req.param("id");
    const actor = c.get("user");
    if (!isUuid(id)) throw new AppError("ORDER_NOT_FOUND");
    const orderId = id.toLowerCase();

    return idempotency.execute(c, `POST /orders/${orderId}/customer-link`, body, () => {
      // Re-read inside the transaction so checks and update see the same state.
      const order = loadOrder(orderId);
      if (order.status === "selesai") throw new AppError("ORDER_FINALIZED");
      if (order.customer_user_id !== null) throw new AppError("CUSTOMER_ALREADY_LINKED");
      if (order.version !== body.expected_version) throw new AppError("ORDER_VERSION_CONFLICT");

      const now = Date.now();
      const customerId = consumeLinkCode(db, body.customer_link_code, order.id, now);
      const res = db
        .query(
          `UPDATE orders SET customer_user_id = ?, version = version + 1, updated_at = ?
            WHERE id = ? AND version = ? AND customer_user_id IS NULL AND status <> 'selesai'`,
        )
        .run(customerId, now, order.id, body.expected_version);
      if (res.changes !== 1) throw new AppError("ORDER_VERSION_CONFLICT");

      audit(db, {
        actorId: actor.id,
        action: "customer_link.bound",
        entityType: "order",
        entityId: order.id,
        requestId: c.get("requestId"),
        metadata: { customer_user_id: customerId, via: "binding" },
        now,
      });
      return { status: 200, data: { order: serializeOrderSummary(findOrderById(db, order.id)!) } };
    });
  });

  return r;
}
