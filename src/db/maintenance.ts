import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * Consistent snapshot via VACUUM INTO a new file (spec §20), then integrity and FK checks on the copy.
 * Refuses to overwrite an existing file.
 */
export function runBackup(db: Database, output: string) {
  const target = resolve(output);
  if (existsSync(target)) throw new Error(`File tujuan sudah ada: ${target}`);
  mkdirSync(dirname(target), { recursive: true });
  db.query("VACUUM INTO ?").run(target);

  const copy = new Database(target, { readonly: true });
  try {
    const integrity = copy.query<{ integrity_check: string }, []>("PRAGMA integrity_check").all();
    const fk = copy.query("PRAGMA foreign_key_check").all();
    const schema = copy.query<{ v: number | null }, []>("SELECT MAX(version) AS v FROM schema_migrations").get()?.v ?? null;
    const ok = integrity.length === 1 && integrity[0]?.integrity_check === "ok" && fk.length === 0;
    copy.close();
    if (!ok) {
      rmSync(target, { force: true });
      throw new Error("Backup gagal verifikasi integritas; file dihapus");
    }
    const sha256 = createHash("sha256").update(readFileSync(target)).digest("hex");
    return { output: target, schema_version: schema, integrity: "ok", foreign_keys: "ok", sha256 };
  } catch (e) {
    try {
      copy.close();
    } catch {}
    throw e;
  }
}

const DAY = 86_400_000;

/** Removes expired technical rows. Never touches orders, logs, payments, notifications, or audit. */
export function runCleanup(db: Database, now = Date.now()) {
  return db
    .transaction(() => {
      const idem = db.query("DELETE FROM idempotency_records WHERE expires_at <= ?").run(now).changes;
      // Unconsumed codes that expired or were revoked more than a day ago carry no history.
      const codes = db
        .query(
          `DELETE FROM customer_link_codes
            WHERE consumed_at IS NULL AND (expires_at <= ? OR revoked_at <= ?)`,
        )
        .run(now - DAY, now - DAY).changes;
      return { idempotency_records_deleted: idem, link_codes_deleted: codes };
    })
    .immediate();
}
