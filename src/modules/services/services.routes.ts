import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { ok } from "../../shared/http.ts";
import type { AppEnv } from "../../shared/types.ts";
import { requireRole } from "../auth-context/middleware.ts";

interface ServiceRow {
  id: string;
  name: string;
  workflow_json: string;
  config_version: number;
  pricing_mode: "manual";
}

export function servicesRoutes(db: Database) {
  const r = new Hono<AppEnv>();
  const list = db.query<ServiceRow, []>(
    "SELECT id, name, workflow_json, config_version, pricing_mode FROM services WHERE active = 1 ORDER BY id",
  );

  r.get("/", requireRole("cashier", "operational", "owner"), (c) =>
    ok(
      c,
      list.all().map((s) => ({
        id: s.id,
        name: s.name,
        pricing_mode: s.pricing_mode,
        config_version: s.config_version,
        requires_weight: true,
        workflow: JSON.parse(s.workflow_json) as string[],
      })),
    ),
  );

  return r;
}
