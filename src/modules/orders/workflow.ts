import type { Role } from "../auth-context/app-users.repository.ts";
import type { OrderRow, OrderStatus } from "./orders.repository.ts";

export const STATUS_LABELS: Record<OrderStatus, string> = {
  diterima: "Diterima Kasir",
  dicuci: "Proses Dicuci",
  dikeringkan: "Proses Dikeringkan",
  disetrika: "Disetrika dan Dirapikan",
  siap_diambil: "Siap Diambil",
  selesai: "Selesai",
};

const ACTION_LABELS: Partial<Record<OrderStatus, string>> = {
  dicuci: "Ubah ke Dicuci",
  dikeringkan: "Ubah ke Dikeringkan",
  disetrika: "Ubah ke Disetrika",
  siap_diambil: "Ubah ke Siap Diambil",
};

/** Five display stages; `selesai` is reported separately (spec §7.3). */
export const DISPLAY_STAGES: OrderStatus[] = ["diterima", "dicuci", "dikeringkan", "disetrika", "siap_diambil"];

export const workflowOf = (o: Pick<OrderRow, "workflow_json">) => JSON.parse(o.workflow_json) as OrderStatus[];

/** Next status in the order's snapshot workflow, or null when terminal. */
export function nextStatus(o: Pick<OrderRow, "workflow_json" | "status">): OrderStatus | null {
  const wf = workflowOf(o);
  const i = wf.indexOf(o.status);
  return i >= 0 && i + 1 < wf.length ? wf[i + 1]! : null;
}

export type NextAction =
  | { type: "transition"; to_status: OrderStatus; label: string }
  | { type: "complete"; to_status: "selesai"; label: string }
  | null;

/** Next action depends on the caller's role and the order state (spec §11.6). */
export function nextActionFor(role: Role, o: Pick<OrderRow, "workflow_json" | "status">): NextAction {
  if (o.status === "selesai") return null;
  if (o.status === "siap_diambil") {
    return role === "cashier" || role === "operational" ? { type: "complete", to_status: "selesai", label: "Selesai dan Serahkan" } : null;
  }
  if (role !== "operational") return null;
  const next = nextStatus(o);
  if (!next || next === "selesai") return null;
  return { type: "transition", to_status: next, label: ACTION_LABELS[next] ?? `Ubah ke ${STATUS_LABELS[next]}` };
}
