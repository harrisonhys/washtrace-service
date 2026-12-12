import type { Database } from "bun:sqlite";
import { Hono, type Context } from "hono";
import { AppError } from "../../shared/errors.ts";
import { iso, ok } from "../../shared/http.ts";
import { isValidDate, localDayRangeUtc, localToday } from "../../shared/time.ts";
import type { AppEnv } from "../../shared/types.ts";
import { requireRole } from "../auth-context/middleware.ts";

function reportDate(c: Context<AppEnv>, timeZone: string): string {
  const unknown = Object.keys(c.req.query()).filter((k) => k !== "date");
  if (unknown.length) throw new AppError("VALIDATION_ERROR", Object.fromEntries(unknown.map((k) => [k, "Parameter tidak dikenal"])));
  const date = c.req.query("date") ?? localToday(timeZone);
  if (!isValidDate(date)) throw new AppError("VALIDATION_ERROR", { date: "Format YYYY-MM-DD" });
  return date;
}

const sum = (db: Database, sql: string, ...p: number[]) => db.query<{ v: number | null }, number[]>(sql).get(...p)?.v ?? 0;

export function reportsRoutes(db: Database, timeZone: string) {
  const r = new Hono<AppEnv>();
  r.use(requireRole("owner"));

  // ---------------------------------------------------------------- daily finance (spec §8.3)
  r.get("/daily", (c) => {
    const date = reportDate(c, timeZone);
    const { start, end } = localDayRangeUtc(date, timeZone);

    // All aggregates are read in one transaction for a consistent snapshot.
    const data = db.transaction(() => ({
      revenue_received_rupiah: sum(db, "SELECT SUM(amount_rupiah) AS v FROM payments WHERE paid_at >= ? AND paid_at < ?", start, end),
      order_value_created_rupiah: sum(db, "SELECT SUM(total_rupiah) AS v FROM orders WHERE created_at >= ? AND created_at < ?", start, end),
      orders_created_count: sum(db, "SELECT COUNT(*) AS v FROM orders WHERE created_at >= ? AND created_at < ?", start, end),
      orders_completed_count: sum(db, "SELECT COUNT(*) AS v FROM orders WHERE completed_at >= ? AND completed_at < ?", start, end),
      // Reconstructed at the cutoff from the payment ledger, not the current payment_status.
      outstanding_rupiah: sum(
        db,
        `SELECT SUM(o.total_rupiah) AS v FROM orders o
          WHERE o.created_at < ?
            AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.paid_at < ?)`,
        end,
        end,
      ),
    }))();

    return ok(c, { date, timezone: timeZone, currency: "IDR", ...data, generated_at: iso(Date.now()) });
  });

  // ---------------------------------------------------------------- staff productivity (spec §8.4)
  r.get("/staff-productivity", (c) => {
    const date = reportDate(c, timeZone);
    const { start, end } = localDayRangeUtc(date, timeZone);

    const result = db.transaction(() => {
      const groups = db
        .query<
          { staff_id: string; shift: string | null; station: string | null; order_count: number; completed_count: number },
          [number, number, number]
        >(
          `SELECT assigned_staff_id AS staff_id, assigned_shift AS shift, assigned_station AS station,
                  COUNT(*) AS order_count,
                  SUM(CASE WHEN completed_at IS NOT NULL AND completed_at < ? THEN 1 ELSE 0 END) AS completed_count
             FROM orders
            WHERE assigned_staff_id IS NOT NULL AND assigned_at >= ? AND assigned_at < ?
            GROUP BY assigned_staff_id, assigned_shift, assigned_station`,
        )
        .all(end, start, end);

      // Process transitions (not the initial log, not hand-over), counted once per staff.
      const updates = db
        .query<{ staff_id: string; n: number }, [number, number]>(
          `SELECT changed_by AS staff_id, COUNT(*) AS n FROM order_status_logs
            WHERE changed_at >= ? AND changed_at < ? AND from_status IS NOT NULL AND to_status <> 'selesai'
            GROUP BY changed_by`,
        )
        .all(start, end);

      const staffIds = new Set([...groups.map((g) => g.staff_id), ...updates.map((u) => u.staff_id)]);
      const names = new Map(
        [...staffIds].map((id) => [
          id,
          db.query<{ display_name: string }, [string]>("SELECT display_name FROM app_users WHERE id = ?").get(id)?.display_name ?? "",
        ]),
      );
      const updatesBy = new Map(updates.map((u) => [u.staff_id, u.n]));

      return [...staffIds]
        .map((id) => {
          const mine = groups.filter((g) => g.staff_id === id);
          const orderCount = mine.reduce((a, g) => a + g.order_count, 0);
          const completed = mine.reduce((a, g) => a + g.completed_count, 0);
          const single = mine.length === 1 ? mine[0]! : null;
          return {
            staff_id: id,
            display_name: names.get(id) ?? "",
            shift: single?.shift ?? null,
            station: single?.station ?? null,
            order_count: orderCount,
            completed_count: completed,
            completion_percentage: orderCount === 0 ? null : Math.round((completed / orderCount) * 1000) / 10,
            stage_updates_count: updatesBy.get(id) ?? 0,
            shift_groups: mine.map((g) => ({ shift: g.shift, station: g.station, order_count: g.order_count })),
          };
        })
        .sort((a, b) => b.order_count - a.order_count || a.display_name.localeCompare(b.display_name));
    })();

    return ok(c, {
      date,
      timezone: timeZone,
      cohort_basis: "assigned_on_date",
      cutoff_at: iso(end),
      items: result,
      generated_at: iso(Date.now()),
    });
  });

  return r;
}
