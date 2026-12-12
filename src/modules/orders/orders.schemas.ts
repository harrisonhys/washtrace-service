import { z } from "zod";
import { normalizeIndonesianPhone } from "../../shared/phone.ts";
import { linkCodeSchema } from "../customer-links/link-codes.ts";

const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_ESTIMATE_MS = 90 * 86_400_000;

const name = z
  .string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1).max(100).refine((s) => !CONTROL.test(s), "Tidak boleh mengandung karakter kontrol"));

/** Optional free text: null or non-empty after trim (empty strings are not valid values, spec §10). */
const optionalText = (max: number) =>
  z
    .string()
    .transform((s) => s.trim())
    .pipe(z.string().min(1, "Tidak boleh kosong; kirim null").max(max))
    .nullable()
    .optional()
    .transform((v) => v ?? null);

export const whatsappNumber = z.string().transform((v, ctx) => {
  const n = normalizeIndonesianPhone(v);
  if (!n) {
    ctx.addIssue({ code: "custom", message: "Nomor WhatsApp tidak valid (08…, 628…, atau +628…)" });
    return z.NEVER;
  }
  return n;
});

export const expectedVersion = z.number().int().positive();

export const createOrderSchema = z
  .strictObject({
    customer_name: name,
    whatsapp_number: whatsappNumber,
    whatsapp_opt_in: z.boolean(),
    weight_grams: z.number().int().min(1).max(1_000_000),
    service_id: z.string().min(1).max(50),
    estimated_ready_at: z.iso.datetime({ offset: true }).transform((s) => Date.parse(s)),
    notes: optionalText(1000),
    total_rupiah: z.number().int().min(0).max(1_000_000_000),
    pricing_note: optionalText(500),
    customer_link_code: linkCodeSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.total_rupiah === 0 && v.pricing_note === null) {
      ctx.addIssue({ code: "custom", path: ["pricing_note"], message: "Wajib diisi jika total 0" });
    }
  });

/** Time-dependent check kept outside the schema so the schema stays pure. */
export function estimateError(estimatedReadyAt: number, now: number): string | null {
  if (estimatedReadyAt <= now) return "Harus setelah waktu sekarang";
  if (estimatedReadyAt > now + MAX_ESTIMATE_MS) return "Maksimal 90 hari ke depan";
  return null;
}

export const printEventSchema = z.strictObject({
  outcome: z.enum(["printed", "failed"]),
  device_label: optionalText(100),
});

export const customerLinkSchema = z.strictObject({
  customer_link_code: linkCodeSchema,
  expected_version: expectedVersion,
});
