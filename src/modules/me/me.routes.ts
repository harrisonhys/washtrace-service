import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import { hashLinkCode } from "../customer-links/link-codes.ts";
import { z } from "zod";
import { AppError } from "../../shared/errors.ts";
import { iso, ok, readJson } from "../../shared/http.ts";
import { idempotencyKey, requestHash, type IdempotencyStore } from "../../shared/idempotency.ts";
import { normalizeIndonesianPhone } from "../../shared/phone.ts";
import type { AppEnv } from "../../shared/types.ts";
import { capabilitiesFor, type AppUser, type AppUsersRepository } from "../auth-context/app-users.repository.ts";
import { requireRole } from "../auth-context/middleware.ts";

const CONTROL = /[\u0000-\u001f\u007f]/;

const patchSchema = z
  .strictObject({
    display_name: z
      .string()
      .transform((s) => s.trim())
      .pipe(z.string().min(1).max(100).refine((s) => !CONTROL.test(s), "Tidak boleh mengandung karakter kontrol"))
      .optional(),
    contact_phone: z
      .string()
      .nullable()
      .transform((v, ctx) => {
        if (v === null) return null;
        const n = normalizeIndonesianPhone(v);
        if (!n) {
          ctx.addIssue({ code: "custom", message: "Nomor tidak valid (gunakan format 08…, 628…, atau +628…)" });
          return z.NEVER;
        }
        return n;
      })
      .optional(),
  })
  .refine((v) => v.display_name !== undefined || v.contact_phone !== undefined, "Minimal satu field diisi");

export function serializeMe(u: AppUser) {
  return {
    id: u.id,
    auth_user_id: u.auth_user_id,
    display_name: u.display_name,
    role: u.role,
    status: u.status,
    shift: u.shift,
    station: u.station,
    contact_phone: u.contact_phone,
    capabilities: capabilitiesFor(u.role),
  };
}

export function meRoutes(deps: {
  db: Database;
  users: AppUsersRepository;
  idempotency: IdempotencyStore;
  linkCodeTtlSeconds: number;
}) {
  const { db, users, idempotency } = deps;
  const r = new Hono<AppEnv>();

  r.get("/", (c) => ok(c, serializeMe(c.get("user"))));

  r.patch("/", async (c) => {
    const body = await readJson(c, patchSchema);
    const updated = users.updateProfile(c.get("user").id, body);
    return ok(c, serializeMe(updated));
  });

  // Spec §6.1 and §11.2. Raw code is returned once and never persisted (hash only).
  r.post("/customer-link-codes", requireRole("customer"), async (c) => {
    const key = idempotencyKey(c);
    await readJson(c, z.strictObject({}));
    const user = c.get("user");
    const operation = "POST /me/customer-link-codes";
    const hash = requestHash(operation, user.id, {});

    if (idempotency.find(user.id, operation, key)) throw new AppError("LINK_CODE_REISSUE_REQUIRED");

    const code = randomBytes(16).toString("base64url"); // 128-bit
    const codeHash = hashLinkCode(code);
    const now = Date.now();
    const expiresAt = now + deps.linkCodeTtlSeconds * 1000;

    try {
      db.transaction(() => {
        db.query(
          "UPDATE customer_link_codes SET revoked_at = ? WHERE user_id = ? AND consumed_at IS NULL AND revoked_at IS NULL",
        ).run(now, user.id);
        db.query(
          "INSERT INTO customer_link_codes (id, user_id, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
        ).run(crypto.randomUUID(), user.id, codeHash, now, expiresAt);
        db.query(
          `INSERT INTO audit_logs (id, actor_user_id, action, entity_type, entity_id, request_id, occurred_at)
           VALUES (?, ?, 'customer_link_code.issued', 'app_user', ?, ?, ?)`,
        ).run(crypto.randomUUID(), user.id, user.id, c.get("requestId"), now);
        // Success marker only; never store the raw code.
        idempotency.save(user.id, operation, key, hash, 201, null);
      }).immediate();
    } catch (e) {
      // Concurrent request with the same key won the race.
      if (String(e).includes("UNIQUE constraint failed: idempotency_records")) throw new AppError("LINK_CODE_REISSUE_REQUIRED");
      throw e;
    }

    return ok(c, { link_code: code, expires_at: iso(expiresAt) }, 201);
  });

  return r;
}
