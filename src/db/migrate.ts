import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { migrations } from "./migrations/index.ts";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function ensureTable(db: Database) {
  db.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       version INTEGER PRIMARY KEY,
       checksum TEXT NOT NULL,
       applied_at INTEGER NOT NULL
     )`,
  );
}

/** Applies pending migrations in order. Fails if an applied migration's checksum changed. */
export function migrate(db: Database): number {
  ensureTable(db);
  const applied = new Map(
    db
      .query<{ version: number; checksum: string }, []>("SELECT version, checksum FROM schema_migrations")
      .all()
      .map((r) => [r.version, r.checksum]),
  );
  let count = 0;
  for (const m of migrations) {
    const checksum = sha256(m.sql);
    const existing = applied.get(m.version);
    if (existing !== undefined) {
      if (existing !== checksum) throw new Error(`Migration ${m.version} (${m.name}) checksum mismatch`);
      continue;
    }
    db.transaction(() => {
      db.exec(m.sql);
      db.query("INSERT INTO schema_migrations (version, checksum, applied_at) VALUES (?, ?, ?)").run(
        m.version,
        checksum,
        Date.now(),
      );
    }).immediate();
    count++;
  }
  return count;
}

/** True when every known migration is applied with a matching checksum. */
export function schemaUpToDate(db: Database): boolean {
  try {
    const rows = db.query<{ version: number; checksum: string }, []>("SELECT version, checksum FROM schema_migrations").all();
    const map = new Map(rows.map((r) => [r.version, r.checksum]));
    return migrations.every((m) => map.get(m.version) === sha256(m.sql));
  } catch {
    return false;
  }
}
