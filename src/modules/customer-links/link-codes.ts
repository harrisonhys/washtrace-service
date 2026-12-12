import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { z } from "zod";
import { AppError } from "../../shared/errors.ts";

/** 128-bit random value encoded as base64url without padding → 22 chars. */
export const linkCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/, "Format kode penghubung tidak valid");

export const hashLinkCode = (code: string) => createHash("sha256").update(code).digest("hex");

/**
 * Consumes a one-time link code for `orderId` and returns the customer's app_user id.
 * Must run inside the caller's transaction. Any failure → CUSTOMER_LINK_INVALID without
 * revealing whose code it was (spec §6.1, §12.2).
 */
export function consumeLinkCode(db: Database, code: string, orderId: string, now: number): string {
  const row = db
    .query<{ id: string; user_id: string; role: string; status: string }, [string, number]>(
      `SELECT c.id, c.user_id, u.role, u.status
         FROM customer_link_codes c JOIN app_users u ON u.id = c.user_id
        WHERE c.code_hash = ? AND c.consumed_at IS NULL AND c.revoked_at IS NULL AND c.expires_at > ?`,
    )
    .get(hashLinkCode(code), now);
  if (!row || row.role !== "customer" || row.status !== "active") throw new AppError("CUSTOMER_LINK_INVALID");

  const res = db
    .query(
      `UPDATE customer_link_codes SET consumed_at = ?, consumed_order_id = ?
        WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL`,
    )
    .run(now, orderId, row.id);
  if (res.changes !== 1) throw new AppError("CUSTOMER_LINK_INVALID");
  return row.user_id;
}
