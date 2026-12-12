import type { Database, SQLQueryBindings } from "bun:sqlite";
import { Hono, type Context } from "hono";
import { createHash } from "node:crypto";
import { z } from "zod";
import { AppError } from "../../shared/errors.ts";
import { iso, isUuid, ok, readJson } from "../../shared/http.ts";
import { daysBetween, isValidDate, localDayRangeUtc } from "../../shared/time.ts";
import type { AppEnv } from "../../shared/types.ts";
import type { AppUser } from "../auth-context/app-users.repository.ts";
import { requireRole } from "../auth-context/middleware.ts";
import { ORDER_STATUSES, findOrderById, type OrderRow, type OrderStatus } from "./orders.repository.ts";
import { DISPLAY_STAGES, STATUS_LABELS, nextActionFor, workflowOf } from "./workflow.ts";

const isStaff = (u: AppUser) => u.role !== "customer";

// ------------------------------------------------------------------ serializers

export function serializeListItem(o: OrderRow) {
  return {
    id: o.id,
    order_number: o.order_number,
    customer_name: o.customer_name,
    service_id: o.service_id,
    service_name: o.service_name,
    weight_grams: o.weight_grams,
    status: o.status,
    status_label: STATUS_LABELS[o.status],
    total_rupiah: o.total_rupiah,
    currency: o.currency,
    payment_status: o.payment_status,
    estimated_ready_at: iso(o.estimated_ready_at),
    created_at: iso(o.created_at),
    completed_at: iso(o.completed_at),
    version: o.version,
  };
}

interface LogRow {
  id: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  changed_at: number;
  changed_by: string;
  changed_by_name: string;
  note: string | null;
}

/** Timeline of the five display stages (spec §7.3). Staff see actor and notes; customers do not. */
export function buildTimeline(db: Database, o: OrderRow, viewer: AppUser) {
  const logs = db
    .query<LogRow, [string]>(
      `SELECT l.id, l.from_status, l.to_status, l.changed_at, l.changed_by, u.display_name AS changed_by_name, l.note
         FROM order_status_logs l JOIN app_users u ON u.id = l.changed_by
        WHERE l.order_id = ? ORDER BY l.sequence_no`,
    )
    .all(o.id);
  const byStatus = new Map(logs.map((l) => [l.to_status, l]));
  const wf = workflowOf(o);
  const staff = isStaff(viewer);

  return DISPLAY_STAGES.map((status) => {
    const log = byStatus.get(status);
    const base = { status, label: STATUS_LABELS[status] };
    if (!wf.includes(status)) return { ...base, state: "skipped" as const, reason: "service_workflow", changed_at: null };
    const state = !log ? "pending" : status === o.status ? "current" : "completed";
    return {
      ...base,
      state,
      changed_at: log ? iso(log.changed_at) : null,
      ...(staff && log ? { changed_by: { id: log.changed_by, display_name: log.changed_by_name }, note: log.note } : {}),
    };
  });
}

interface PaymentRow {
  id: string;
  amount_rupiah: number;
  method: string;
  reference: string | null;
  paid_at: number;
  recorded_by: string;
}

export function serializeDetail(db: Database, o: OrderRow, viewer: AppUser) {
  const staff = isStaff(viewer);
  const payment = db
    .query<PaymentRow, [string]>("SELECT id, amount_rupiah, method, reference, paid_at, recorded_by FROM payments WHERE order_id = ?")
    .get(o.id);
  return {
    ...serializeListItem(o),
    order_id: o.id,
    customer_linked: o.customer_user_id !== null,
    workflow: workflowOf(o),
    pricing_mode: o.pricing_mode,
    pricing_note: o.pricing_note,
    payment: payment
      ? {
          id: payment.id,
          amount_rupiah: payment.amount_rupiah,
          method: payment.method,
          paid_at: iso(payment.paid_at),
          ...(staff ? { reference: payment.reference, recorded_by: payment.recorded_by } : {}),
        }
      : null,
    timeline: buildTimeline(db, o, viewer),
    next_action: nextActionFor(viewer.role, o),
    updated_at: iso(o.updated_at),
    // Staff-only operational fields (spec §11.6, §17.7).
    ...(staff
      ? {
          whatsapp_number: o.whatsapp_number,
          whatsapp_opt_in: o.whatsapp_opt_in_at !== null,
          notes: o.notes,
          assigned_staff_id: o.assigned_staff_id,
          completed_by: o.completed_by,
          created_by: o.created_by,
        }
      : {}),
  };
}

/** Loads an order visible to `viewer`. Customers get 404 for orders they do not own (spec §12.2). */
export function loadVisibleOrder(db: Database, id: string, viewer: AppUser): OrderRow {
  const order = isUuid(id) ? findOrderById(db, id.toLowerCase()) : null;
  if (!order) throw new AppError("ORDER_NOT_FOUND");
  if (viewer.role === "customer" && order.customer_user_id !== viewer.id) throw new AppError("ORDER_NOT_FOUND");
  return order;
}

// ------------------------------------------------------------------ list helpers

const CODE_RE = /^ORD-\d{4,}$/;

/** Accepts outer whitespace and an optional decorative '#'; returns ORD-… or null. */
export function normalizeOrderCode(input: string): string | null {
  const s = input.trim().replace(/^#/, "").toUpperCase();
  return CODE_RE.test(s) ? s : null;
}

const listQuery = z.strictObject({
  view: z.enum(["active", "completed", "all"]).optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  date_from: z.string().refine(isValidDate, "Format YYYY-MM-DD").optional(),
  date_to: z.string().refine(isValidDate, "Format YYYY-MM-DD").optional(),
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(500).optional(),
});

function parseQuery<S extends z.ZodType>(c: Context<AppEnv>, schema: S): z.infer<S> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const i of parsed.error.issues) fields[i.path.join(".") || "query"] ??= i.message;
    throw new AppError("VALIDATION_ERROR", fields);
  }
  return parsed.data;
}

interface Cursor {
  k: [number, string];
  h: string;
}
const filterHash = (o: unknown) => createHash("sha256").update(JSON.stringify(o)).digest("base64url").slice(0, 16);
const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function decodeCursor(raw: string, expectedHash: string): Cursor {
  try {
    const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Cursor;
    if (
      c.h === expectedHash &&
      Array.isArray(c.k) &&
      typeof c.k[0] === "number" &&
      typeof c.k[1] === "string" &&
      isUuid(c.k[1])
    ) {
      return c;
    }
  } catch {}
  throw new AppError("VALIDATION_ERROR", { cursor: "Cursor tidak valid untuk filter ini" });
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

function listOrders(db: Database, c: Context<AppEnv>, endpoint: "orders" | "history", timeZone: string) {
  const q = parseQuery(c, listQuery);
  const user = c.get("user");
  const view = q.view ?? (endpoint === "orders" ? "active" : "all");

  const where: string[] = [];
  const params: SQLQueryBindings[] = [];

  // Scope is enforced first and cannot be widened by any query parameter.
  if (user.role === "customer") {
    where.push("customer_user_id = ?");
    params.push(user.id);
  }
  if (view === "active") where.push("status <> 'selesai'");
  if (view === "completed") where.push("status = 'selesai'");
  if (q.status) {
    where.push("status = ?");
    params.push(q.status);
  }
  if (q.date_from && q.date_to && daysBetween(q.date_from, q.date_to) < 0) {
    throw new AppError("VALIDATION_ERROR", { date_to: "Tidak boleh sebelum date_from" });
  }
  if (q.date_from && q.date_to && daysBetween(q.date_from, q.date_to) > 365) {
    throw new AppError("VALIDATION_ERROR", { date_to: "Rentang maksimal 366 hari" });
  }
  if (q.date_from) {
    where.push("created_at >= ?");
    params.push(localDayRangeUtc(q.date_from, timeZone).start);
  }
  if (q.date_to) {
    where.push("created_at < ?");
    params.push(localDayRangeUtc(q.date_to, timeZone).end);
  }
  if (q.q) {
    const code = normalizeOrderCode(q.q);
    if (code) {
      where.push("order_number = ?");
      params.push(code);
    } else if (isStaff(user)) {
      if (q.q.length < 2) throw new AppError("VALIDATION_ERROR", { q: "Minimal 2 karakter untuk pencarian nama" });
      where.push("customer_name LIKE ? ESCAPE '\\'");
      params.push(`${escapeLike(q.q)}%`);
    } else {
      throw new AppError("VALIDATION_ERROR", { q: "Gunakan kode order, contoh ORD-0001" });
    }
  }

  const hash = filterHash({ endpoint, view, status: q.status, df: q.date_from, dt: q.date_to, q: q.q, u: user.id });
  if (q.cursor) {
    const cur = decodeCursor(q.cursor, hash);
    where.push("(created_at < ? OR (created_at = ? AND id < ?))");
    params.push(cur.k[0], cur.k[0], cur.k[1]);
  }

  const sql = `SELECT * FROM orders ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
               ORDER BY created_at DESC, id DESC LIMIT ?`;
  const rows = db.query<OrderRow, SQLQueryBindings[]>(sql).all(...params, q.limit + 1);
  const hasMore = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const last = page.at(-1);

  return ok(
    c,
    page.map(serializeListItem),
    200,
    { has_more: hasMore, next_cursor: hasMore && last ? encodeCursor({ k: [last.created_at, last.id], h: hash }) : null },
  );
}

// ------------------------------------------------------------------ routers

export function ordersReadRoutes(db: Database, timeZone: string) {
  const r = new Hono<AppEnv>();

  r.get("/", (c) => listOrders(db, c, "orders", timeZone));

  // Static path registered explicitly so it is never treated as an id (spec §11).
  r.post("/resolve-qr", requireRole("operational"), async (c) => {
    const body = await readJson(c, z.strictObject({ qr_payload: z.string().max(256) }));
    const code = normalizeOrderCode(body.qr_payload);
    if (!code) throw new AppError("VALIDATION_ERROR", { qr_payload: "QR bukan kode order WashTrace" });
    const order = db.query<OrderRow, [string]>("SELECT * FROM orders WHERE order_number = ?").get(code);
    if (!order) throw new AppError("ORDER_NOT_FOUND");
    return ok(c, serializeDetail(db, order, c.get("user")));
  });

  r.get("/:id", (c) => {
    const user = c.get("user");
    return ok(c, serializeDetail(db, loadVisibleOrder(db, c.req.param("id"), user), user));
  });

  r.get("/:id/timeline", (c) => {
    const user = c.get("user");
    const o = loadVisibleOrder(db, c.req.param("id"), user);
    return ok(c, {
      order_id: o.id,
      order_number: o.order_number,
      status: o.status,
      version: o.version,
      timeline: buildTimeline(db, o, user),
      completed_at: iso(o.completed_at),
      next_action: nextActionFor(user.role, o),
    });
  });

  return r;
}

export function historyRoutes(db: Database, timeZone: string) {
  const r = new Hono<AppEnv>();
  r.get("/", (c) => listOrders(db, c, "history", timeZone));
  return r;
}

const queueQuery = z.strictObject({
  status: z.enum(ORDER_STATUSES.filter((s) => s !== "selesai") as [OrderStatus, ...OrderStatus[]]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(500).optional(),
});

/** Operational queue: non-final orders, oldest first (spec §11.8). */
export function operationsRoutes(db: Database) {
  const r = new Hono<AppEnv>();
  r.get("/queue", requireRole("operational"), (c) => {
    const q = parseQuery(c, queueQuery);
    const user = c.get("user");
    const where = ["status <> 'selesai'"];
    const params: SQLQueryBindings[] = [];
    if (q.status) {
      where.push("status = ?");
      params.push(q.status);
    }
    const total = db
      .query<{ n: number }, SQLQueryBindings[]>(`SELECT COUNT(*) AS n FROM orders WHERE ${where.join(" AND ")}`)
      .get(...params)!.n;

    const hash = filterHash({ endpoint: "queue", status: q.status });
    if (q.cursor) {
      const cur = decodeCursor(q.cursor, hash);
      where.push("(created_at > ? OR (created_at = ? AND id > ?))");
      params.push(cur.k[0], cur.k[0], cur.k[1]);
    }
    const rows = db
      .query<OrderRow, SQLQueryBindings[]>(
        `SELECT * FROM orders WHERE ${where.join(" AND ")} ORDER BY created_at ASC, id ASC LIMIT ?`,
      )
      .all(...params, q.limit + 1);
    const hasMore = rows.length > q.limit;
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);

    return ok(
      c,
      page.map((o) => ({ ...serializeListItem(o), notes: o.notes, next_action: nextActionFor(user.role, o) })),
      200,
      {
        total_active: total,
        has_more: hasMore,
        next_cursor: hasMore && last ? encodeCursor({ k: [last.created_at, last.id], h: hash }) : null,
      },
    );
  });
  return r;
}
