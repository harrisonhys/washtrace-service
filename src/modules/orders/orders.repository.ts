import type { Database } from "bun:sqlite";
import { iso } from "../../shared/http.ts";

export const ORDER_STATUSES = ["diterima", "dicuci", "dikeringkan", "disetrika", "siap_diambil", "selesai"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface OrderRow {
  id: string;
  order_number: string;
  sequence_id: number;
  customer_user_id: string | null;
  customer_name: string;
  whatsapp_number: string;
  whatsapp_opt_in_at: number | null;
  whatsapp_opt_in_recorded_by: string | null;
  service_id: string;
  service_name: string;
  workflow_json: string;
  service_config_version: number;
  weight_grams: number;
  notes: string | null;
  pricing_mode: "manual";
  pricing_note: string | null;
  total_rupiah: number;
  currency: "IDR";
  payment_status: "belum_lunas" | "lunas";
  status: OrderStatus;
  estimated_ready_at: number;
  assigned_staff_id: string | null;
  assigned_at: number | null;
  assigned_shift: string | null;
  assigned_station: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
  completed_by: string | null;
  version: number;
}

export const findOrderById = (db: Database, id: string) =>
  db.query<OrderRow, [string]>("SELECT * FROM orders WHERE id = ?").get(id);

/** Order number: "ORD-" + sequence, min 4 digits, grows past 9999 (spec §9.4). */
export const formatOrderNumber = (seq: number) => `ORD-${String(seq).padStart(4, "0")}`;

/** Compact order shape used in mutation responses (spec §11.4). */
export function serializeOrderSummary(o: OrderRow) {
  return {
    id: o.id,
    order_number: o.order_number,
    customer_name: o.customer_name,
    customer_linked: o.customer_user_id !== null,
    service_id: o.service_id,
    weight_grams: o.weight_grams,
    total_rupiah: o.total_rupiah,
    currency: o.currency,
    payment_status: o.payment_status,
    status: o.status,
    estimated_ready_at: iso(o.estimated_ready_at),
    version: o.version,
  };
}

/** Label data; QR payload is exactly the order number (spec §11.7). */
export function serializeLabel(o: OrderRow) {
  return {
    qr_payload: o.order_number,
    order_number: o.order_number,
    customer_name: o.customer_name,
    service_name: o.service_name,
    weight_grams: o.weight_grams,
    created_at: iso(o.created_at),
    label_version: 1,
  };
}
