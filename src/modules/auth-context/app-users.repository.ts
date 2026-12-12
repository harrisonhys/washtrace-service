import type { Database } from "bun:sqlite";

export const ROLES = ["customer", "cashier", "operational", "owner"] as const;
export type Role = (typeof ROLES)[number];

export interface AppUser {
  id: string;
  auth_issuer: string;
  auth_user_id: string;
  display_name: string;
  contact_phone: string | null;
  role: Role;
  status: "active" | "disabled";
  shift: string | null;
  station: string | null;
  created_at: number;
  updated_at: number;
}

function initialName(name: string | null): string {
  // Strip control characters and clamp to 1–100 chars.
  const clean = (name ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100);
  return clean.length > 0 ? clean : "Pengguna";
}

export function createAppUsersRepository(db: Database) {
  const insert = db.query(
    `INSERT INTO app_users (id, auth_issuer, auth_user_id, display_name, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'customer', 'active', ?, ?)
     ON CONFLICT (auth_issuer, auth_user_id) DO NOTHING`,
  );
  const byAuth = db.query<AppUser, [string, string]>(
    "SELECT * FROM app_users WHERE auth_issuer = ? AND auth_user_id = ?",
  );
  const byId = db.query<AppUser, [string]>("SELECT * FROM app_users WHERE id = ?");

  return {
    /** Resolve or atomically create (as customer) the local user for a verified auth identity. */
    resolve(issuer: string, authUserId: string, name: string | null): AppUser {
      const existing = byAuth.get(issuer, authUserId);
      if (existing) return existing;
      const now = Date.now();
      insert.run(crypto.randomUUID(), issuer, authUserId, initialName(name), now, now);
      const row = byAuth.get(issuer, authUserId);
      if (!row) throw new Error("app_user resolve failed");
      return row;
    },

    findById(id: string): AppUser | null {
      return byId.get(id);
    },

    findByAuth(issuer: string, authUserId: string): AppUser | null {
      return byAuth.get(issuer, authUserId);
    },

    updateProfile(id: string, patch: { display_name?: string; contact_phone?: string | null }): AppUser {
      const current = byId.get(id);
      if (!current) throw new Error("app_user not found");
      db.query("UPDATE app_users SET display_name = ?, contact_phone = ?, updated_at = ? WHERE id = ?").run(
        patch.display_name ?? current.display_name,
        patch.contact_phone !== undefined ? patch.contact_phone : current.contact_phone,
        Date.now(),
        id,
      );
      return byId.get(id)!;
    },
  };
}

export type AppUsersRepository = ReturnType<typeof createAppUsersRepository>;

const CAPABILITIES: Record<Role, string[]> = {
  customer: ["profile.update", "link_code.create", "order.read_own", "history.read_own"],
  cashier: [
    "services.read",
    "order.create",
    "order.read",
    "label.print",
    "order.complete",
    "customer_link.bind",
    "payment.record",
    "history.read",
  ],
  operational: ["services.read", "queue.read", "qr.resolve", "order.read", "order.transition", "order.complete", "history.read"],
  owner: ["services.read", "order.read", "history.read", "reports.read"],
};

export const capabilitiesFor = (role: Role) => CAPABILITIES[role];
