import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBackup, runCleanup } from "../src/db/maintenance.ts";
import type { SendRequest, SendResult, WhatsAppAdapter } from "../src/modules/notifications/adapter.ts";
import { createDispatcher } from "../src/modules/notifications/dispatcher.ts";
import { createLogger } from "../src/shared/logger.ts";
import { localDayRangeUtc } from "../src/shared/time.ts";
import { asRole, get, orderBody, post, setup, type T } from "./helpers.ts";

let t: T;
const logger = createLogger("error", "test");

class FakeAdapter implements WhatsAppAdapter {
  name = "fake";
  sent: SendRequest[] = [];
  constructor(
    public script: SendResult[] = [],
    public deduplicates = false,
  ) {}
  async send(req: SendRequest): Promise<SendResult> {
    this.sent.push(req);
    return this.script.shift() ?? { outcome: "accepted", providerMessageId: `m-${this.sent.length}`, httpStatus: 200 };
  }
}

const state = () => t.db.query<any, []>("SELECT state, attempts, last_error_code, provider_message_id, next_attempt_at FROM notifications").get();

beforeEach(async () => {
  t = setup({ NOTIFICATION_ENABLED: "true", WHATSAPP_PROVIDER: "webhook", WHATSAPP_API_BASE_URL: "https://wa.test/send", WHATSAPP_API_TOKEN: "x" });
  await asRole(t, "cashier", "cccccccc-0000-4000-8000-000000000001", "cashier");
  await asRole(t, "ops", "cccccccc-0000-4000-8000-000000000002", "operational", { shift: "Pagi", station: "Cuci" });
  await asRole(t, "ops2", "cccccccc-0000-4000-8000-000000000003", "operational", { shift: "Sore" });
  await asRole(t, "owner", "cccccccc-0000-4000-8000-000000000004", "owner");
});
afterEach(() => t.cleanup());

async function createOrder(over: Record<string, unknown> = {}) {
  return (await post(t, "/api/v1/orders", "cashier", orderBody(over))).body.data;
}

describe("dispatcher", () => {
  test("pending notification is sent once and marked accepted (not 'delivered')", async () => {
    const created = await createOrder();
    expect(created.notification_state).toBe("pending");
    const adapter = new FakeAdapter();
    const d = createDispatcher({ db: t.db, adapter, logger, maxAttempts: 5 });
    expect(await d.tick()).toBe(1);
    expect(await d.tick()).toBe(0);
    expect(adapter.sent).toHaveLength(1);
    expect(adapter.sent[0]!.recipient).toBe("+6281234567890");
    expect(adapter.sent[0]!.text).toContain(created.order.order_number);
    expect(state()).toMatchObject({ state: "accepted", attempts: 1, provider_message_id: "m-1" });
    expect(t.db.query<any, []>("SELECT outcome FROM notification_attempts").all()).toEqual([{ outcome: "accepted" }]);
  });

  test("WT-AC-24: provider failure never rolls back the order; transient retries then fails", async () => {
    await createOrder();
    let clock = Date.now();
    const adapter = new FakeAdapter([
      { outcome: "transient", errorCode: "HTTP_503", httpStatus: 503 },
      { outcome: "transient", errorCode: "HTTP_503", httpStatus: 503 },
    ]);
    const d = createDispatcher({ db: t.db, adapter, logger, maxAttempts: 2, now: () => clock });
    await d.tick();
    expect(state()).toMatchObject({ state: "pending", attempts: 1, last_error_code: "HTTP_503" });
    expect(state().next_attempt_at).toBe(clock + 10_000);
    expect(await d.tick()).toBe(0); // not due yet
    clock += 10_000;
    await d.tick();
    expect(state()).toMatchObject({ state: "failed", attempts: 2 });
    expect(t.db.query<any, []>("SELECT status FROM orders").get().status).toBe("diterima");
  });

  test("permanent error → failed without retry; ambiguous → unknown when provider cannot dedupe", async () => {
    await createOrder();
    const d1 = createDispatcher({ db: t.db, adapter: new FakeAdapter([{ outcome: "permanent", errorCode: "HTTP_400", httpStatus: 400 }]), logger, maxAttempts: 5 });
    await d1.tick();
    expect(state()).toMatchObject({ state: "failed", last_error_code: "HTTP_400" });

    t.db.query("DELETE FROM notification_attempts").run();
    t.db.query("UPDATE notifications SET state = 'pending', attempts = 0, next_attempt_at = 0").run();
    const d2 = createDispatcher({ db: t.db, adapter: new FakeAdapter([{ outcome: "ambiguous", errorCode: "TIMEOUT", httpStatus: null }]), logger, maxAttempts: 5 });
    await d2.tick();
    expect(state()).toMatchObject({ state: "unknown", last_error_code: "TIMEOUT" });
  });

  test("WT-AC-25: expired lease after a crash is marked unknown, not blindly resent", async () => {
    await createOrder();
    const now = Date.now();
    t.db.query("UPDATE notifications SET state = 'processing', attempts = 1, lease_until = ?").run(now - 1);
    const adapter = new FakeAdapter();
    await createDispatcher({ db: t.db, adapter, logger, maxAttempts: 5 }).tick();
    expect(adapter.sent).toHaveLength(0);
    expect(state()).toMatchObject({ state: "unknown", last_error_code: "LEASE_EXPIRED" });
  });

  test("expired lease is retried when the provider deduplicates", async () => {
    await createOrder();
    t.db.query("UPDATE notifications SET state = 'processing', attempts = 1, lease_until = ?").run(Date.now() - 1);
    const adapter = new FakeAdapter([], true);
    await createDispatcher({ db: t.db, adapter, logger, maxAttempts: 5 }).tick();
    expect(adapter.sent).toHaveLength(1);
    expect(state()).toMatchObject({ state: "accepted", attempts: 2 });
  });

  test("WT-AC-27: opt-in false is skipped and never sent", async () => {
    const created = await createOrder({ whatsapp_opt_in: false });
    expect(created.notification_state).toBe("skipped");
    const adapter = new FakeAdapter();
    await createDispatcher({ db: t.db, adapter, logger, maxAttempts: 5 }).tick();
    expect(adapter.sent).toHaveLength(0);
    expect(state()).toMatchObject({ state: "skipped", last_error_code: "NO_OPT_IN" });
  });
});

describe("owner reports", () => {
  test("WT-AC-28: Jakarta day boundaries; revenue uses paid_at, not created_at", async () => {
    const { start } = localDayRangeUtc("2026-11-28", "Asia/Jakarta");
    expect(new Date(start).toISOString()).toBe("2026-11-27T17:00:00.000Z");

    const a = (await createOrder({ total_rupiah: 30000 })).order;
    const b = (await createOrder({ total_rupiah: 20000 })).order;
    await post(t, `/api/v1/orders/${a.id}/payment`, "cashier", { amount_rupiah: 30000, method: "cash", expected_version: 1 });

    // Move order b's creation to yesterday 23:59 WIB and order a's payment to today 00:01 WIB.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
    const { start: todayStart } = localDayRangeUtc(today, "Asia/Jakarta");
    t.db.query("UPDATE orders SET created_at = ? WHERE id = ?").run(todayStart - 60_000, b.id);
    t.db.query("UPDATE payments SET paid_at = ? WHERE order_id = ?").run(todayStart + 60_000, a.id);

    const r = (await get(t, `/api/v1/owner/reports/daily?date=${today}`, "owner")).body.data;
    expect(r).toMatchObject({
      date: today,
      timezone: "Asia/Jakarta",
      currency: "IDR",
      revenue_received_rupiah: 30000,
      order_value_created_rupiah: 30000,
      orders_created_count: 1,
      orders_completed_count: 0,
      outstanding_rupiah: 20000,
    });

    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const y = (await get(t, `/api/v1/owner/reports/daily?date=${yesterday}`, "owner")).body.data;
    expect(y).toMatchObject({ revenue_received_rupiah: 0, orders_created_count: 1, outstanding_rupiah: 20000 });
  });

  test("WT-AC-29: productivity cohort; helpers are not double counted; zero denominator → null", async () => {
    const o1 = (await createOrder()).order;
    const o2 = (await createOrder({ service_id: "cuci_kering" })).order;
    // ops starts both (becomes assignee); ops2 helps with o1.
    await post(t, `/api/v1/orders/${o1.id}/transitions`, "ops", { to_status: "dicuci", expected_version: 1 });
    await post(t, `/api/v1/orders/${o2.id}/transitions`, "ops", { to_status: "dicuci", expected_version: 1 });
    await post(t, `/api/v1/orders/${o2.id}/transitions`, "ops", { to_status: "dikeringkan", expected_version: 2 });
    await post(t, `/api/v1/orders/${o2.id}/transitions`, "ops", { to_status: "siap_diambil", expected_version: 3 });
    await post(t, `/api/v1/orders/${o2.id}/completion`, "cashier", { expected_version: 4 });
    await post(t, `/api/v1/orders/${o1.id}/transitions`, "ops2", { to_status: "dikeringkan", expected_version: 2 });

    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
    const r = (await get(t, `/api/v1/owner/reports/staff-productivity?date=${today}`, "owner")).body.data;
    expect(r.cohort_basis).toBe("assigned_on_date");
    const ops = r.items.find((i: any) => i.display_name === "ops");
    const ops2 = r.items.find((i: any) => i.display_name === "ops2");
    expect(ops).toMatchObject({ order_count: 2, completed_count: 1, completion_percentage: 50, stage_updates_count: 4, shift: "Pagi", station: "Cuci" });
    expect(ops2).toMatchObject({ order_count: 0, completed_count: 0, completion_percentage: null, stage_updates_count: 1 });
  });

  test("reports are owner-only and validate date", async () => {
    expect((await get(t, "/api/v1/owner/reports/daily", "cashier")).res.status).toBe(403);
    expect((await get(t, "/api/v1/owner/reports/daily?date=2026-13-01", "owner")).res.status).toBe(400);
    expect((await get(t, "/api/v1/owner/reports/daily?foo=1", "owner")).res.status).toBe(400);
    expect((await get(t, "/api/v1/owner/reports/daily", "owner")).res.status).toBe(200);
  });
});

describe("rate limit, backup, cleanup", () => {
  test("WT-AC-34: link-code creation limited to 5/min per user", async () => {
    await asRole(t, "cust", "cccccccc-0000-4000-8000-000000000009", "customer");
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await post(t, "/api/v1/me/customer-link-codes", "cust", {})).res.status);
    expect(statuses.slice(0, 5).every((s) => s === 201)).toBe(true);
    const last = await post(t, "/api/v1/me/customer-link-codes", "cust", {});
    expect(last.res.status).toBe(429);
    expect(last.res.headers.get("retry-after")).toMatch(/^\d+$/);
  });

  test("WT-AC-32: backup snapshot passes integrity and keeps data", async () => {
    await createOrder();
    const dir = mkdtempSync(join(tmpdir(), "wt-backup-"));
    try {
      const out = join(dir, "b.sqlite");
      const r = runBackup(t.db, out);
      expect(r).toMatchObject({ integrity: "ok", foreign_keys: "ok", schema_version: 2 });
      expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(existsSync(out)).toBe(true);
      expect(() => runBackup(t.db, out)).toThrow(); // never overwrites
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("cleanup removes only expired technical rows", async () => {
    await createOrder();
    t.db.query("UPDATE idempotency_records SET expires_at = 1").run();
    const r = runCleanup(t.db);
    expect(r.idempotency_records_deleted).toBe(1);
    expect(t.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM orders").get()!.n).toBe(1);
  });
});
