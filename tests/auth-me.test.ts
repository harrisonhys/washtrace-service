import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { normalizeIndonesianPhone } from "../src/shared/phone.ts";
import { setup } from "./helpers.ts";

const UID = "11111111-1111-4111-8111-111111111111";
let t: ReturnType<typeof setup>;

beforeEach(() => {
  t = setup();
  t.auth.tokens.set("tok-a", { id: UID, name: "Gissele" });
});
afterEach(() => t.cleanup());

describe("auth context and /me", () => {
  test("WT-AC-01: first GET /me creates a customer app_user", async () => {
    const res = await t.request("/api/v1/me", { token: "tok-a" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { data } = (await res.json()) as any;
    expect(data.role).toBe("customer");
    expect(data.auth_user_id).toBe(UID);
    expect(data.display_name).toBe("Gissele");
    expect(data.capabilities).toContain("link_code.create");
  });

  test("WT-AC-02: concurrent first requests create exactly one app_user", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => t.request("/api/v1/me", { token: "tok-a" })));
    expect(results.every((r) => r.status === 200)).toBe(true);
    const n = t.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM app_users").get()!.n;
    expect(n).toBe(1);
  });

  test("WT-AC-03: expired / invalid / disabled tokens map to the right codes", async () => {
    t.auth.tokens.set("expired", "ACCESS_TOKEN_EXPIRED");
    t.auth.tokens.set("disabled", "ACCOUNT_DISABLED");
    const cases: [string | undefined, number, string][] = [
      [undefined, 401, "UNAUTHENTICATED"],
      ["expired", 401, "ACCESS_TOKEN_EXPIRED"],
      ["unknown", 401, "UNAUTHENTICATED"],
      ["disabled", 403, "ACCOUNT_DISABLED"],
    ];
    for (const [token, status, code] of cases) {
      const res = await t.request("/api/v1/me", { token });
      expect(res.status).toBe(status);
      expect(((await res.json()) as any).error.code).toBe(code);
    }
  });

  test("WT-AC-04: auth service unavailable → 503", async () => {
    t.auth.tokens.set("down", "AUTH_SERVICE_UNAVAILABLE");
    const res = await t.request("/api/v1/me", { token: "down" });
    expect(res.status).toBe(503);
  });

  test("locally disabled app_user is rejected", async () => {
    await t.request("/api/v1/me", { token: "tok-a" });
    t.db.query("UPDATE app_users SET status = 'disabled'").run();
    const res = await t.request("/api/v1/me", { token: "tok-a" });
    expect(res.status).toBe(403);
  });

  test("WT-AC-05: PATCH /me rejects role and normalises phone", async () => {
    const bad = await t.request("/api/v1/me", { method: "PATCH", token: "tok-a", json: { role: "owner" } });
    expect(bad.status).toBe(400);
    const good = await t.request("/api/v1/me", {
      method: "PATCH",
      token: "tok-a",
      json: { display_name: "  Gissele A ", contact_phone: "0812-3456-7890" },
    });
    expect(good.status).toBe(200);
    const { data } = (await good.json()) as any;
    expect(data.role).toBe("customer");
    expect(data.display_name).toBe("Gissele A");
    expect(data.contact_phone).toBe("+6281234567890");
  });

  test("GET /services is forbidden for customers, allowed for cashier", async () => {
    expect((await t.request("/api/v1/services", { token: "tok-a" })).status).toBe(403);
    t.db.query("UPDATE app_users SET role = 'cashier'").run();
    const res = await t.request("/api/v1/services", { token: "tok-a" });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as any;
    expect(data.map((s: any) => s.id).sort()).toEqual(["cuci_kering", "cuci_setrika", "karpet", "satuan"]);
  });
});

describe("customer link codes", () => {
  const KEY = "22222222-2222-4222-8222-222222222222";

  test("issues a code once; same key → 409; new key revokes the old code", async () => {
    const first = await t.request("/api/v1/me/customer-link-codes", { method: "POST", token: "tok-a", json: {}, headers: { "Idempotency-Key": KEY } });
    expect(first.status).toBe(201);
    const code = ((await first.json()) as any).data.link_code as string;
    expect(code).toMatch(/^[A-Za-z0-9_-]{22}$/);

    const replay = await t.request("/api/v1/me/customer-link-codes", { method: "POST", token: "tok-a", json: {}, headers: { "Idempotency-Key": KEY } });
    expect(replay.status).toBe(409);
    expect(((await replay.json()) as any).error.code).toBe("LINK_CODE_REISSUE_REQUIRED");

    const second = await t.request("/api/v1/me/customer-link-codes", {
      method: "POST",
      token: "tok-a",
      json: {},
      headers: { "Idempotency-Key": "33333333-3333-4333-8333-333333333333" },
    });
    expect(second.status).toBe(201);
    const open = t.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM customer_link_codes WHERE revoked_at IS NULL").get()!.n;
    expect(open).toBe(1);
    // Raw code never stored.
    const stored = t.db.query<{ code_hash: string }, []>("SELECT code_hash FROM customer_link_codes").all();
    expect(stored.some((r) => r.code_hash === code)).toBe(false);
  });

  test("requires Idempotency-Key and customer role", async () => {
    expect((await t.request("/api/v1/me/customer-link-codes", { method: "POST", token: "tok-a", json: {} })).status).toBe(400);
    await t.request("/api/v1/me", { token: "tok-a" });
    t.db.query("UPDATE app_users SET role = 'cashier'").run();
    const res = await t.request("/api/v1/me/customer-link-codes", { method: "POST", token: "tok-a", json: {}, headers: { "Idempotency-Key": KEY } });
    expect(res.status).toBe(403);
  });
});

describe("misc", () => {
  test("health live and ready", async () => {
    expect((await t.request("/api/v1/health/live")).status).toBe(200);
    expect((await t.request("/api/v1/health/ready")).status).toBe(200);
  });

  test("ready is 503 when auth service is down", async () => {
    t.auth.readyValue = false;
    expect((await t.request("/api/v1/health/ready")).status).toBe(503);
  });

  test("body over 32 KiB → 413", async () => {
    const res = await t.request("/api/v1/me", { method: "PATCH", token: "tok-a", json: { display_name: "x".repeat(40_000) } });
    expect(res.status).toBe(413);
  });

  test("phone normalisation", () => {
    expect(normalizeIndonesianPhone("081234567890")).toBe("+6281234567890");
    expect(normalizeIndonesianPhone("6281234567890")).toBe("+6281234567890");
    expect(normalizeIndonesianPhone("+62 812 3456 7890")).toBe("+6281234567890");
    expect(normalizeIndonesianPhone("021123456")).toBeNull();
    expect(normalizeIndonesianPhone("+1555123456")).toBeNull();
  });
});
