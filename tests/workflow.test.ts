import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asRole, get, newKey, orderBody, post, setup, type T } from "./helpers.ts";

let t: T;
let ids: Record<string, string>;

beforeEach(async () => {
  t = setup();
  ids = {
    cashier: await asRole(t, "cashier", "bbbbbbbb-0000-4000-8000-000000000001", "cashier"),
    ops: await asRole(t, "ops", "bbbbbbbb-0000-4000-8000-000000000002", "operational", { shift: "Pagi", station: "Cuci" }),
    ops2: await asRole(t, "ops2", "bbbbbbbb-0000-4000-8000-000000000003", "operational"),
    owner: await asRole(t, "owner", "bbbbbbbb-0000-4000-8000-000000000004", "owner"),
    cust: await asRole(t, "cust", "bbbbbbbb-0000-4000-8000-000000000005", "customer"),
    cust2: await asRole(t, "cust2", "bbbbbbbb-0000-4000-8000-000000000006", "customer"),
  };
});
afterEach(() => t.cleanup());

const count = (sql: string) => t.db.query<{ n: number }, []>(sql).get()!.n;

async function createOrder(over: Record<string, unknown> = {}) {
  await Bun.sleep(2); // distinct created_at so newest/oldest ordering is deterministic
  const { body } = await post(t, "/api/v1/orders", "cashier", orderBody(over));
  return body.data.order as { id: string; order_number: string; version: number };
}

async function linkedOrder(token = "cust") {
  const { body } = await post(t, "/api/v1/me/customer-link-codes", token, {});
  return createOrder({ customer_link_code: body.data.link_code });
}

async function step(id: string, to: string, version: number, token = "ops") {
  return post(t, `/api/v1/orders/${id}/transitions`, token, { to_status: to, expected_version: version });
}

/** Advances an order through the given statuses; returns the final version. */
async function advance(id: string, statuses: string[], from = 1) {
  let v = from;
  for (const s of statuses) {
    const { res, body } = await step(id, s, v);
    expect(res.status).toBe(200);
    v = body.data.order.version;
  }
  return v;
}

describe("transitions", () => {
  test("WT-AC-13: one step updates status, version, log and outbox; assigns the operator", async () => {
    const o = await createOrder();
    const { res, body } = await step(o.id, "dicuci", 1);
    expect(res.status).toBe(200);
    expect(body.data.order).toMatchObject({ status: "dicuci", version: 2 });
    expect(body.data.next_action).toEqual({ type: "transition", to_status: "dikeringkan", label: "Ubah ke Dikeringkan" });
    expect(count("SELECT COUNT(*) AS n FROM order_status_logs")).toBe(2);
    expect(count("SELECT COUNT(*) AS n FROM notifications WHERE event_type = 'status_berubah'")).toBe(1);
    const row = t.db.query<any, []>("SELECT assigned_staff_id, assigned_shift, assigned_station FROM orders").get();
    expect(row).toEqual({ assigned_staff_id: ids.ops, assigned_shift: "Pagi", assigned_station: "Cuci" });
  });

  test("WT-AC-14: skipping or going backwards → 409 and nothing changes", async () => {
    const o = await createOrder();
    for (const to of ["dikeringkan", "siap_diambil", "diterima", "selesai"]) {
      const { res, body } = await step(o.id, to, 1);
      expect(res.status).toBe(409);
      expect(body.error.code).toBe("INVALID_STATUS_TRANSITION");
    }
    expect(count("SELECT COUNT(*) AS n FROM order_status_logs")).toBe(1);
    expect(t.db.query<any, []>("SELECT status, version FROM orders").get()).toEqual({ status: "diterima", version: 1 });
  });

  test("WT-AC-15: Cuci Kering goes dikeringkan → siap_diambil; setrika is skipped without a fake log", async () => {
    const o = await createOrder({ service_id: "cuci_kering" });
    expect((await step(o.id, "disetrika", 3)).res.status).toBe(409);
    const v = await advance(o.id, ["dicuci", "dikeringkan", "siap_diambil"]);
    expect(v).toBe(4);
    const { body } = await get(t, `/api/v1/orders/${o.id}/timeline`, "ops");
    const setrika = body.data.timeline.find((s: any) => s.status === "disetrika");
    expect(setrika).toMatchObject({ state: "skipped", reason: "service_workflow", changed_at: null });
    expect(count("SELECT COUNT(*) AS n FROM order_status_logs WHERE to_status = 'disetrika'")).toBe(0);
  });

  test("WT-AC-16: two different mutations with the same version → one wins, one 409", async () => {
    const o = await createOrder();
    const [a, b] = await Promise.all([step(o.id, "dicuci", 1, "ops"), step(o.id, "dicuci", 1, "ops2")]);
    const statuses = [a.res.status, b.res.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect([a.body, b.body].find((x) => x.error)?.error.code).toBe("ORDER_VERSION_CONFLICT");
    expect(count("SELECT COUNT(*) AS n FROM order_status_logs")).toBe(2);
    expect(count("SELECT COUNT(*) AS n FROM notifications")).toBe(2);
  });

  test("WT-AC-17: same key replays transition without a second log", async () => {
    const o = await createOrder();
    const key = newKey();
    const a = await post(t, `/api/v1/orders/${o.id}/transitions`, "ops", { to_status: "dicuci", expected_version: 1 }, key);
    const b = await post(t, `/api/v1/orders/${o.id}/transitions`, "ops", { to_status: "dicuci", expected_version: 1 }, key);
    expect(a.res.status).toBe(200);
    expect(b.res.status).toBe(200);
    expect(b.res.headers.get("x-idempotent-replay")).toBe("true");
    expect(count("SELECT COUNT(*) AS n FROM order_status_logs")).toBe(2);
  });

  test("WT-AC-23: cashier/owner cannot transition", async () => {
    const o = await createOrder();
    for (const tok of ["cashier", "owner", "cust"]) expect((await step(o.id, "dicuci", 1, tok)).res.status).toBe(403);
  });

  test("WT-AC-26: reaching siap_diambil creates exactly one siap_diambil notification", async () => {
    const o = await createOrder();
    await advance(o.id, ["dicuci", "dikeringkan", "disetrika", "siap_diambil"]);
    const lastLog = t.db.query<{ id: string }, []>("SELECT id FROM order_status_logs WHERE to_status = 'siap_diambil'").get()!;
    const rows = t.db.query<any, [string]>("SELECT event_type FROM notifications WHERE status_log_id = ?").all(lastLog.id);
    expect(rows).toEqual([{ event_type: "siap_diambil" }]);
  });
});

describe("completion and payment", () => {
  async function ready() {
    const o = await createOrder();
    const v = await advance(o.id, ["dicuci", "dikeringkan", "disetrika", "siap_diambil"]);
    return { id: o.id, v };
  }

  test("WT-AC-20: completion from siap_diambil; leaves queue, appears in completed", async () => {
    const { id, v } = await ready();
    const { res, body } = await post(t, `/api/v1/orders/${id}/completion`, "cashier", { expected_version: v });
    expect(res.status).toBe(200);
    expect(body.data.order.status).toBe("selesai");
    expect(body.data.order.completed_at).toBeTruthy();
    expect(body.data.order.payment_status).toBe("belum_lunas"); // never auto-settled

    const queue = await get(t, "/api/v1/operations/queue", "ops");
    expect(queue.body.meta.total_active).toBe(0);
    const done = await get(t, "/api/v1/orders?view=completed", "cashier");
    expect(done.body.data.map((x: any) => x.id)).toEqual([id]);
    expect(count("SELECT COUNT(*) AS n FROM notifications WHERE event_type = 'selesai'")).toBe(1);
    expect(count("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'order.completed'")).toBe(1);
  });

  test("completion before siap_diambil → 409; owner → 403", async () => {
    const o = await createOrder();
    expect((await post(t, `/api/v1/orders/${o.id}/completion`, "ops", { expected_version: 1 })).body.error.code).toBe(
      "INVALID_STATUS_TRANSITION",
    );
    expect((await post(t, `/api/v1/orders/${o.id}/completion`, "owner", { expected_version: 1 })).res.status).toBe(403);
  });

  test("WT-AC-21: finalized order rejects transition, payment and binding", async () => {
    const { id, v } = await ready();
    await post(t, `/api/v1/orders/${id}/completion`, "ops", { expected_version: v });
    const fv = v + 1;
    expect((await step(id, "dicuci", fv)).body.error.code).toBe("ORDER_FINALIZED");
    expect(
      (await post(t, `/api/v1/orders/${id}/payment`, "cashier", { amount_rupiah: 24000, method: "cash", expected_version: fv })).body.error
        .code,
    ).toBe("ORDER_FINALIZED");
    expect((await post(t, `/api/v1/orders/${id}/completion`, "ops", { expected_version: fv })).body.error.code).toBe("ORDER_FINALIZED");
  });

  test("WT-AC-22: payment succeeds once; wrong amount rejected; ledger not duplicated", async () => {
    const o = await createOrder();
    const wrong = await post(t, `/api/v1/orders/${o.id}/payment`, "cashier", { amount_rupiah: 20000, method: "cash", expected_version: 1 });
    expect(wrong.res.status).toBe(422);
    expect(wrong.body.error.code).toBe("PAYMENT_AMOUNT_MISMATCH");

    const noRef = await post(t, `/api/v1/orders/${o.id}/payment`, "cashier", { amount_rupiah: 24000, method: "manual_transfer", expected_version: 1 });
    expect(noRef.res.status).toBe(400);

    const ok = await post(t, `/api/v1/orders/${o.id}/payment`, "cashier", { amount_rupiah: 24000, method: "cash", expected_version: 1 });
    expect(ok.res.status).toBe(201);
    expect(ok.body.data.order).toEqual({ id: o.id, payment_status: "lunas", version: 2 });

    const again = await post(t, `/api/v1/orders/${o.id}/payment`, "cashier", { amount_rupiah: 24000, method: "cash", expected_version: 2 });
    expect(again.res.status).toBe(409);
    expect(again.body.error.code).toBe("PAYMENT_ALREADY_RECORDED");
    expect(count("SELECT COUNT(*) AS n FROM payments")).toBe(1);
  });

  test("payment: cashier only", async () => {
    const o = await createOrder();
    for (const tok of ["ops", "owner", "cust"]) {
      expect((await post(t, `/api/v1/orders/${o.id}/payment`, tok, { amount_rupiah: 24000, method: "cash", expected_version: 1 })).res.status).toBe(403);
    }
  });
});

describe("reads, scope and QR", () => {
  test("WT-AC-06: customer cannot see someone else's order via detail/timeline/list/history", async () => {
    const mine = await linkedOrder("cust");
    const theirs = await linkedOrder("cust2");
    const walkIn = await createOrder();

    expect((await get(t, `/api/v1/orders/${mine.id}`, "cust")).res.status).toBe(200);
    for (const id of [theirs.id, walkIn.id]) {
      expect((await get(t, `/api/v1/orders/${id}`, "cust")).res.status).toBe(404);
      expect((await get(t, `/api/v1/orders/${id}/timeline`, "cust")).res.status).toBe(404);
      expect((await get(t, `/api/v1/orders/${id}/notification-status`, "cust")).res.status).toBe(404);
    }
    const list = await get(t, "/api/v1/orders?view=all", "cust");
    expect(list.body.data.map((x: any) => x.id)).toEqual([mine.id]);
    const hist = await get(t, "/api/v1/history", "cust");
    expect(hist.body.data.map((x: any) => x.id)).toEqual([mine.id]);
    // Customer cannot widen scope with extra parameters.
    expect((await get(t, `/api/v1/orders?customer_user_id=${ids.cust2}`, "cust")).res.status).toBe(400);
    // Searching another customer's code yields nothing.
    expect((await get(t, `/api/v1/history?q=${theirs.order_number}`, "cust")).body.data).toEqual([]);
  });

  test("WT-AC-07: same phone number does not link orders to a customer", async () => {
    await t.request("/api/v1/me", { method: "PATCH", token: "cust", json: { contact_phone: "081234567890" } });
    await createOrder({ whatsapp_number: "081234567890" });
    expect((await get(t, "/api/v1/history", "cust")).body.data).toEqual([]);
  });

  test("customer detail hides staff-only fields; staff detail includes them", async () => {
    const o = await linkedOrder("cust");
    await step(o.id, "dicuci", 1);
    const c = (await get(t, `/api/v1/orders/${o.id}`, "cust")).body.data;
    expect(c.whatsapp_number).toBeUndefined();
    expect(c.notes).toBeUndefined();
    expect(c.next_action).toBeNull();
    expect(c.timeline[1].changed_by).toBeUndefined();
    const s = (await get(t, `/api/v1/orders/${o.id}`, "ops")).body.data;
    expect(s.whatsapp_number).toBe("+6281234567890");
    expect(s.timeline[1].changed_by.id).toBe(ids.ops);
    expect(s.timeline.map((x: any) => x.state)).toEqual(["completed", "current", "pending", "pending", "pending"]);
  });

  test("next_action depends on role", async () => {
    const o = await createOrder();
    const v = await advance(o.id, ["dicuci", "dikeringkan", "disetrika", "siap_diambil"]);
    expect(v).toBe(5);
    expect((await get(t, `/api/v1/orders/${o.id}`, "cashier")).body.data.next_action.type).toBe("complete");
    expect((await get(t, `/api/v1/orders/${o.id}`, "ops")).body.data.next_action.type).toBe("complete");
    expect((await get(t, `/api/v1/orders/${o.id}`, "owner")).body.data.next_action).toBeNull();
  });

  test("WT-AC-12: resolve-qr accepts code and #code, rejects URLs/arbitrary content, operational only", async () => {
    const o = await createOrder();
    for (const p of [o.order_number, ` #${o.order_number} `, o.order_number.toLowerCase()]) {
      const { res, body } = await post(t, "/api/v1/orders/resolve-qr", "ops", { qr_payload: p }, null);
      expect(res.status).toBe(200);
      expect(body.data.id).toBe(o.id);
    }
    for (const p of ["https://evil.example/ORD-0001", "hello", "ORD-12"]) {
      expect((await post(t, "/api/v1/orders/resolve-qr", "ops", { qr_payload: p }, null)).res.status).toBe(400);
    }
    expect((await post(t, "/api/v1/orders/resolve-qr", "ops", { qr_payload: "ORD-9999" }, null)).res.status).toBe(404);
    expect((await post(t, "/api/v1/orders/resolve-qr", "cashier", { qr_payload: o.order_number }, null)).res.status).toBe(403);
  });

  test("queue: oldest first, total_active independent of page size, cursor pagination", async () => {
    const created = [];
    for (let i = 0; i < 5; i++) created.push(await createOrder({ customer_name: `Pelanggan ${i}` }));
    const p1 = await get(t, "/api/v1/operations/queue?limit=2", "ops");
    expect(p1.body.meta.total_active).toBe(5);
    expect(p1.body.meta.has_more).toBe(true);
    expect(p1.body.data.map((x: any) => x.id)).toEqual([created[0]!.id, created[1]!.id]);
    expect(p1.body.data[0].next_action.type).toBe("transition");
    const p2 = await get(t, `/api/v1/operations/queue?limit=2&cursor=${p1.body.meta.next_cursor}`, "ops");
    expect(p2.body.data.map((x: any) => x.id)).toEqual([created[2]!.id, created[3]!.id]);
    // Cursor is bound to the filter.
    expect((await get(t, `/api/v1/operations/queue?status=dicuci&cursor=${p1.body.meta.next_cursor}`, "ops")).res.status).toBe(400);
    expect((await get(t, "/api/v1/operations/queue", "cashier")).res.status).toBe(403);
  });

  test("history: newest first, staff name prefix search, date filters", async () => {
    await createOrder({ customer_name: "Budi" });
    await createOrder({ customer_name: "Bunga" });
    await createOrder({ customer_name: "Citra" });
    const all = await get(t, "/api/v1/history", "owner");
    expect(all.body.data.map((x: any) => x.customer_name)).toEqual(["Citra", "Bunga", "Budi"]);
    const bu = await get(t, "/api/v1/history?q=bu", "cashier");
    expect(bu.body.data.map((x: any) => x.customer_name).sort()).toEqual(["Budi", "Bunga"]);
    expect((await get(t, "/api/v1/history?q=b", "cashier")).res.status).toBe(400);
    expect((await get(t, "/api/v1/history?q=bu", "cust")).res.status).toBe(400);

    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
    expect((await get(t, `/api/v1/history?date_from=${today}&date_to=${today}`, "owner")).body.data.length).toBe(3);
    expect((await get(t, "/api/v1/history?date_from=2020-01-01&date_to=2020-01-02", "owner")).body.data.length).toBe(0);
    expect((await get(t, "/api/v1/history?date_from=2020-01-01&date_to=2021-06-01", "owner")).res.status).toBe(400);
    expect((await get(t, "/api/v1/history?date_from=2020-02-30", "owner")).res.status).toBe(400);
  });

  test("notification-status: customer redacted, staff sees attempts, operational forbidden", async () => {
    const o = await linkedOrder("cust");
    const c = (await get(t, `/api/v1/orders/${o.id}/notification-status`, "cust")).body.data;
    expect(c.indicator).toBe("disabled");
    expect(c.recipient).toBeUndefined();
    expect(c.items[0].attempts).toBeUndefined();
    const s = (await get(t, `/api/v1/orders/${o.id}/notification-status`, "cashier")).body.data;
    expect(s.recipient).toBe("+62812****7890");
    expect(s.items[0]).toMatchObject({ event_type: "order_diterima", state: "skipped", attempts: 0 });
    expect((await get(t, `/api/v1/orders/${o.id}/notification-status`, "ops")).res.status).toBe(403);
  });
});
