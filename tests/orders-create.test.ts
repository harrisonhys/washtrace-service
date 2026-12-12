import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setup } from "./helpers.ts";

const CASHIER = "aaaaaaaa-0000-4000-8000-000000000001";
const CUSTOMER = "aaaaaaaa-0000-4000-8000-000000000002";
const CUSTOMER2 = "aaaaaaaa-0000-4000-8000-000000000003";
const OPS = "aaaaaaaa-0000-4000-8000-000000000004";

let t: ReturnType<typeof setup>;
const key = () => crypto.randomUUID();
const count = (table: string) => t.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;

function validOrder(over: Record<string, unknown> = {}) {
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

async function asRole(token: string, authId: string, role: string) {
  t.auth.tokens.set(token, { id: authId, name: token });
  await t.request("/api/v1/me", { token });
  t.db.query("UPDATE app_users SET role = ? WHERE auth_user_id = ?").run(role, authId);
}

async function linkCode(token = "customer") {
  const res = await t.request("/api/v1/me/customer-link-codes", { method: "POST", token, json: {}, headers: { "Idempotency-Key": key() } });
  return ((await res.json()) as any).data.link_code as string;
}

const create = (body: unknown, k = key(), token = "cashier") =>
  t.request("/api/v1/orders", { method: "POST", token, json: body, headers: { "Idempotency-Key": k } });

beforeEach(async () => {
  t = setup();
  await asRole("cashier", CASHIER, "cashier");
  await asRole("customer", CUSTOMER, "customer");
  await asRole("customer2", CUSTOMER2, "customer");
  await asRole("ops", OPS, "operational");
});
afterEach(() => t.cleanup());

describe("POST /orders", () => {
  test("WT-AC-08: valid create commits order + number + initial log + outbox + audit", async () => {
    const res = await create(validOrder());
    expect(res.status).toBe(201);
    const { data } = (await res.json()) as any;
    expect(data.order.order_number).toBe("ORD-0001");
    expect(data.order.status).toBe("diterima");
    expect(data.order.payment_status).toBe("belum_lunas");
    expect(data.order.customer_linked).toBe(false);
    expect(data.order.version).toBe(1);
    expect(data.label.qr_payload).toBe("ORD-0001");
    expect(data.notification_state).toBe("skipped"); // NOTIFICATION_ENABLED=false in tests

    const row = t.db.query<any, []>("SELECT * FROM orders").get();
    expect(row.whatsapp_number).toBe("+6281234567890");
    expect(JSON.parse(row.workflow_json)).toContain("disetrika");
    expect(count("order_status_logs")).toBe(1);
    expect(count("notifications")).toBe(1);
    const n = t.db.query<any, []>("SELECT state, last_error_code, event_type FROM notifications").get();
    expect(n).toEqual({ state: "skipped", last_error_code: "PROVIDER_DISABLED", event_type: "order_diterima" });
    expect(t.db.query<any, []>("SELECT action FROM audit_logs WHERE action = 'order.created'").get()).toBeTruthy();

    const second = await create(validOrder());
    expect(((await second.json()) as any).data.order.order_number).toBe("ORD-0002");
  });

  test("opt-in false is recorded as skipped NO_OPT_IN", async () => {
    await create(validOrder({ whatsapp_opt_in: false }));
    const n = t.db.query<any, []>("SELECT state, last_error_code FROM notifications").get();
    expect(n).toEqual({ state: "skipped", last_error_code: "NO_OPT_IN" });
  });

  test("WT-AC-09: missing or invalid fields → 400 with no partial rows", async () => {
    const bad = [
      validOrder({ customer_name: "  " }),
      validOrder({ whatsapp_number: "12345" }),
      validOrder({ weight_grams: 0 }),
      validOrder({ weight_grams: 1.5 }),
      validOrder({ whatsapp_opt_in: "true" }),
      validOrder({ estimated_ready_at: "2026-12-01T10:00:00" }), // no offset
      validOrder({ estimated_ready_at: new Date(Date.now() - 1000).toISOString() }),
      validOrder({ estimated_ready_at: new Date(Date.now() + 91 * 86_400_000).toISOString() }),
      validOrder({ total_rupiah: 0 }), // needs pricing_note
      validOrder({ notes: "" }),
      validOrder({ status: "selesai" }), // unknown field
      (({ total_rupiah, ...rest }) => rest)(validOrder()),
    ];
    for (const body of bad) {
      const res = await create(body);
      expect(res.status).toBe(400);
    }
    expect(count("orders")).toBe(0);
    expect(count("order_number_sequence")).toBe(0);
    expect(count("idempotency_records")).toBe(0);
  });

  test("total 0 allowed with pricing_note", async () => {
    expect((await create(validOrder({ total_rupiah: 0, pricing_note: "Garansi cuci ulang" }))).status).toBe(201);
  });

  test("unknown or inactive service → 404 SERVICE_NOT_FOUND", async () => {
    expect((await create(validOrder({ service_id: "nope" }))).status).toBe(404);
    t.db.query("UPDATE services SET active = 0 WHERE id = 'karpet'").run();
    const res = await create(validOrder({ service_id: "karpet" }));
    expect(((await res.json()) as any).error.code).toBe("SERVICE_NOT_FOUND");
    expect(count("orders")).toBe(0);
  });

  test("only cashier can create", async () => {
    for (const token of ["customer", "ops"]) expect((await create(validOrder(), key(), token)).status).toBe(403);
  });

  test("Idempotency-Key is required", async () => {
    const res = await t.request("/api/v1/orders", { method: "POST", token: "cashier", json: validOrder() });
    expect(res.status).toBe(400);
  });

  test("WT-AC-17: same key + same payload replays without duplicates", async () => {
    const k = key();
    const body = validOrder();
    const a = await create(body, k);
    const b = await create(body, k);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.headers.get("x-idempotent-replay")).toBe("true");
    const [da, db] = [((await a.json()) as any).data, ((await b.json()) as any).data];
    expect(db.order.id).toBe(da.order.id);
    expect(count("orders")).toBe(1);
    expect(count("order_status_logs")).toBe(1);
    expect(count("notifications")).toBe(1);
  });

  test("WT-AC-18: same key + different payload → 409 IDEMPOTENCY_KEY_REUSED", async () => {
    const k = key();
    await create(validOrder(), k);
    const res = await create(validOrder({ weight_grams: 4000 }), k);
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(count("orders")).toBe(1);
  });

  test("create with a valid link code links the order to the customer", async () => {
    const code = await linkCode();
    const res = await create(validOrder({ customer_link_code: code }));
    expect(res.status).toBe(201);
    const { data } = (await res.json()) as any;
    expect(data.order.customer_linked).toBe(true);
    expect(JSON.stringify(data)).not.toContain(code);
    const owner = t.db.query<{ auth_user_id: string }, []>(
      "SELECT u.auth_user_id FROM orders o JOIN app_users u ON u.id = o.customer_user_id",
    ).get();
    expect(owner?.auth_user_id).toBe(CUSTOMER);
  });

  test("WT-AC-10: used/expired/unknown link code fails the whole create", async () => {
    const code = await linkCode();
    expect((await create(validOrder({ customer_link_code: code }))).status).toBe(201);

    const reused = await create(validOrder({ customer_link_code: code }));
    expect(reused.status).toBe(422);
    expect(((await reused.json()) as any).error.code).toBe("CUSTOMER_LINK_INVALID");

    const expired = await linkCode("customer2");
    t.db.query("UPDATE customer_link_codes SET expires_at = 1 WHERE consumed_at IS NULL").run();
    expect((await create(validOrder({ customer_link_code: expired }))).status).toBe(422);

    expect((await create(validOrder({ customer_link_code: "A".repeat(22) }))).status).toBe(422);
    expect(count("orders")).toBe(1); // no silent walk-in
  });

  test("revoked (superseded) link code is rejected", async () => {
    const old = await linkCode();
    await linkCode(); // revokes `old`
    expect((await create(validOrder({ customer_link_code: old }))).status).toBe(422);
  });
});

describe("label and print events", () => {
  test("WT-AC-19: label is stable; print failure/reprint never creates a new order", async () => {
    const { data } = (await (await create(validOrder())).json()) as any;
    const id = data.order.id;

    const l1 = (await (await t.request(`/api/v1/orders/${id}/label`, { token: "cashier" })).json()) as any;
    expect(l1.data).toMatchObject({ qr_payload: "ORD-0001", order_number: "ORD-0001", service_name: "Cuci Setrika", label_version: 1 });

    const fail = await t.request(`/api/v1/orders/${id}/print-events`, {
      method: "POST",
      token: "cashier",
      json: { outcome: "failed", device_label: "Printer Kasir 1" },
      headers: { "Idempotency-Key": key() },
    });
    expect(fail.status).toBe(201);
    const printed = await t.request(`/api/v1/orders/${id}/print-events`, {
      method: "POST",
      token: "cashier",
      json: { outcome: "printed" },
      headers: { "Idempotency-Key": key() },
    });
    expect(printed.status).toBe(201);

    const l2 = (await (await t.request(`/api/v1/orders/${id}/label`, { token: "cashier" })).json()) as any;
    expect(l2.data.qr_payload).toBe(l1.data.qr_payload);
    expect(count("orders")).toBe(1);
    expect(t.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM audit_logs WHERE action LIKE 'label.%'").get()!.n).toBe(2);
  });

  test("label: cashier only, unknown id → 404", async () => {
    const { data } = (await (await create(validOrder())).json()) as any;
    expect((await t.request(`/api/v1/orders/${data.order.id}/label`, { token: "ops" })).status).toBe(403);
    expect((await t.request(`/api/v1/orders/${crypto.randomUUID()}/label`, { token: "cashier" })).status).toBe(404);
    expect((await t.request(`/api/v1/orders/not-a-uuid/label`, { token: "cashier" })).status).toBe(404);
  });
});

describe("POST /orders/:id/customer-link", () => {
  async function walkIn() {
    return ((await (await create(validOrder())).json()) as any).data.order as { id: string; version: number };
  }
  const bind = (id: string, body: unknown, k = key()) =>
    t.request(`/api/v1/orders/${id}/customer-link`, { method: "POST", token: "cashier", json: body, headers: { "Idempotency-Key": k } });

  test("WT-AC-11 / binding: walk-in is linked once, version bumps", async () => {
    const order = await walkIn();
    const code = await linkCode();
    const res = await bind(order.id, { customer_link_code: code, expected_version: 1 });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as any;
    expect(data.order.customer_linked).toBe(true);
    expect(data.order.version).toBe(2);

    const again = await bind(order.id, { customer_link_code: await linkCode("customer2"), expected_version: 2 });
    expect(again.status).toBe(409);
    expect(((await again.json()) as any).error.code).toBe("CUSTOMER_ALREADY_LINKED");
  });

  test("stale version → 409 and code is not consumed", async () => {
    const order = await walkIn();
    const code = await linkCode();
    const res = await bind(order.id, { customer_link_code: code, expected_version: 7 });
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error.code).toBe("ORDER_VERSION_CONFLICT");
    expect(t.db.query<any, []>("SELECT consumed_at FROM customer_link_codes WHERE revoked_at IS NULL").get().consumed_at).toBeNull();
  });

  test("finalized order → 409 ORDER_FINALIZED", async () => {
    const order = await walkIn();
    t.db
      .query("UPDATE orders SET status = 'selesai', completed_at = 1, completed_by = created_by WHERE id = ?")
      .run(order.id);
    const res = await bind(order.id, { customer_link_code: await linkCode(), expected_version: 1 });
    expect(((await res.json()) as any).error.code).toBe("ORDER_FINALIZED");
  });

  test("same key replays the bind result", async () => {
    const order = await walkIn();
    const k = key();
    const body = { customer_link_code: await linkCode(), expected_version: 1 };
    expect((await bind(order.id, body, k)).status).toBe(200);
    const replay = await bind(order.id, body, k);
    expect(replay.status).toBe(200);
    expect(replay.headers.get("x-idempotent-replay")).toBe("true");
  });

  test("invalid code → 422; other roles → 403", async () => {
    const order = await walkIn();
    expect((await bind(order.id, { customer_link_code: "B".repeat(22), expected_version: 1 })).status).toBe(422);
    const res = await t.request(`/api/v1/orders/${order.id}/customer-link`, {
      method: "POST",
      token: "customer",
      json: { customer_link_code: "B".repeat(22), expected_version: 1 },
      headers: { "Idempotency-Key": key() },
    });
    expect(res.status).toBe(403);
  });
});
