import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import { requireRole } from "../auth-context/middleware.ts";
import { AppError } from "../../shared/errors.ts";
import { audit } from "../../shared/audit.ts";
import { ok, readJson } from "../../shared/http.ts";
import type { AppEnv } from "../../shared/types.ts";
import page from "./index.txt" with { type: "text" };

export function webRoutes(clientId: string) {
  const r = new Hono<AppEnv>();
  r.get("/", c => {
    c.header("Cache-Control", "no-store");
    return c.html(page.replaceAll("__GOOGLE_CLIENT_ID__", clientId.replace(/[^a-zA-Z0-9._-]/g, "")));
  });
  return r;
}

export function employeeRoutes(db: Database) {
  const r = new Hono<AppEnv>();
  r.use(requireRole("owner"));
  r.get("/", c => ok(c, db.query(`SELECT u.id, u.display_name, g.email, u.role, u.status FROM app_users u JOIN google_users g ON g.user_id = u.id ORDER BY u.display_name, u.id LIMIT 500`).all()));
  r.patch("/:id", async c => {
    const body = await readJson(c, z.strictObject({ role: z.enum(["customer", "cashier", "operational"]), status: z.enum(["active", "disabled"]).optional() }));
    const id = c.req.param("id");
    const updated = db.transaction(() => {
      const user = db.query<{id: string; role: string; status: string}, [string]>("SELECT u.id, u.role, u.status FROM app_users u JOIN google_users g ON g.user_id = u.id WHERE u.id = ?").get(id);
      if (!user) throw new AppError("NOT_FOUND");
      if (user.role === "owner") throw new AppError("FORBIDDEN");
      const now = Date.now();
      db.query("UPDATE app_users SET role = ?, status = ?, updated_at = ? WHERE id = ?").run(body.role, body.status ?? user.status, now, id);
      audit(db, { actorId: c.get("user").id, action: "employee.access_updated", entityType: "app_user", entityId: id, requestId: c.get("requestId"), now, metadata: { previous_role: user.role, role: body.role, previous_status: user.status, status: body.status ?? user.status } });
      return { id, role: body.role, status: body.status ?? user.status };
    }).immediate();
    return ok(c, updated);
  });
  return r;
}
