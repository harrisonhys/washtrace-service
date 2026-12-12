// OpenAPI 3.1 for the WashTrace business API (spec §10–§11).
// Endpoints not yet implemented are tagged "[belum]" in their summary.

type Obj = Record<string, unknown>;

const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
const json = (schema: Obj) => ({ "application/json": { schema } });
const envelope = (data: Obj) => ({
  type: "object",
  properties: { data, request_id: { type: "string", format: "uuid" } },
});
const okRes = (description: string, data: Obj = { type: "object" }) => ({ description, content: json(envelope(data)) });
const err = (description: string) => ({ description, content: json(ref("Error")) });
const bearer = [{ bearerAuth: [] }];
const str = { type: "string" };
const uuid = { type: "string", format: "uuid" };
const int = { type: "integer" };

const idParam = { name: "id", in: "path", required: true, schema: uuid };
const idem = { name: "Idempotency-Key", in: "header", required: true, schema: uuid };
const listParams = [
  { name: "view", in: "query", schema: { type: "string", enum: ["active", "completed", "all"] } },
  { name: "status", in: "query", schema: ref("OrderStatus") },
  { name: "date_from", in: "query", schema: { type: "string", format: "date" } },
  { name: "date_to", in: "query", schema: { type: "string", format: "date" } },
  { name: "q", in: "query", schema: { type: "string", maxLength: 100 } },
  { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
  { name: "cursor", in: "query", schema: str },
];
const commonErrors = {
  "401": err("ACCESS_TOKEN_EXPIRED / UNAUTHENTICATED"),
  "403": err("ACCOUNT_DISABLED / FORBIDDEN"),
  "503": err("AUTH_SERVICE_UNAVAILABLE"),
};

function op(tag: string, summary: string, implemented: boolean, extra: Obj = {}): Obj {
  const { responses, ...rest } = extra as { responses?: Obj };
  return {
    tags: [tag],
    summary: implemented ? summary : `[belum] ${summary}`,
    security: bearer,
    responses: { "200": okRes("Berhasil"), ...commonErrors, ...(responses ?? {}) },
    ...rest,
  };
}
const body = (properties: Obj, required: string[] = []) => ({
  required: true,
  content: json({ type: "object", additionalProperties: false, required, properties }),
});

export const openapi: Obj = {
  openapi: "3.1.0",
  info: {
    title: "WashTrace API",
    version: "0.1.0",
    description: [
      "API bisnis WashTrace. Autentikasi memakai **Google Auth service existing**: login Google di",
      "`https://googleservice.nxt.my.id/api/v1/auth/google`, lalu kirim `access_token` sebagai Bearer.",
      "",
      "Mutasi memerlukan header `Idempotency-Key` (UUID) dan `expected_version`. Replay sukses ditandai header `X-Idempotent-Replay: true`.",
      "Role staff/owner diberikan operator lewat CLI `provision-role`, bukan lewat API.",
    ].join("\n"),
  },
  servers: [{ url: "/api/v1" }],
  tags: ["Health", "Profil", "Layanan", "Pesanan", "Operasional", "Pembayaran", "Owner"].map((name) => ({ name })),
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT (auth service)" } },
    schemas: {
      Error: {
        type: "object",
        properties: {
          error: {
            type: "object",
            properties: { code: str, message: str, fields: { type: "object", additionalProperties: str } },
            required: ["code", "message"],
          },
          request_id: uuid,
        },
      },
      OrderStatus: { type: "string", enum: ["diterima", "dicuci", "dikeringkan", "disetrika", "siap_diambil", "selesai"] },
      Role: { type: "string", enum: ["customer", "cashier", "operational", "owner"] },
      Me: {
        type: "object",
        properties: {
          id: uuid,
          auth_user_id: uuid,
          display_name: str,
          role: ref("Role"),
          status: { type: "string", enum: ["active", "disabled"] },
          shift: { type: ["string", "null"] },
          station: { type: ["string", "null"] },
          contact_phone: { type: ["string", "null"] },
          capabilities: { type: "array", items: str },
        },
      },
      Service: {
        type: "object",
        properties: {
          id: str,
          name: str,
          pricing_mode: { const: "manual" },
          config_version: int,
          requires_weight: { type: "boolean" },
          workflow: { type: "array", items: ref("OrderStatus") },
        },
      },
    },
  },
  paths: {
    "/health/live": {
      get: { tags: ["Health"], summary: "Liveness", security: [], responses: { "200": okRes("Proses hidup") } },
    },
    "/health/ready": {
      get: {
        tags: ["Health"],
        summary: "Readiness (DB, migrasi, auth service)",
        security: [],
        responses: { "200": okRes("Siap"), "503": okRes("Belum siap") },
      },
    },

    "/me": {
      get: op("Profil", "Profil bisnis sendiri", true, { responses: { "200": okRes("Profil", ref("Me")) } }),
      patch: op("Profil", "Ubah display_name / contact_phone", true, {
        requestBody: body({ display_name: { type: "string", minLength: 1, maxLength: 100 }, contact_phone: { type: ["string", "null"] } }),
        responses: { "200": okRes("Profil", ref("Me")), "400": err("VALIDATION_ERROR") },
      }),
    },
    "/me/customer-link-codes": {
      post: op("Profil", "Terbitkan kode penghubung akun (customer)", true, {
        parameters: [idem],
        requestBody: body({}),
        responses: {
          "201": okRes("Kode baru (hanya ditampilkan sekali)", {
            type: "object",
            properties: { link_code: str, expires_at: { type: "string", format: "date-time" } },
          }),
          "409": err("LINK_CODE_REISSUE_REQUIRED"),
        },
      }),
    },

    "/services": {
      get: op("Layanan", "Master layanan aktif (cashier/operational/owner)", true, {
        responses: { "200": okRes("Daftar layanan", { type: "array", items: ref("Service") }) },
      }),
    },

    "/orders": {
      post: op("Pesanan", "Buat pesanan (cashier)", true, {
        parameters: [idem],
        requestBody: body(
          {
            customer_name: { type: "string", minLength: 1, maxLength: 100 },
            whatsapp_number: str,
            whatsapp_opt_in: { type: "boolean" },
            weight_grams: { type: "integer", minimum: 1, maximum: 1000000 },
            service_id: str,
            estimated_ready_at: { type: "string", format: "date-time" },
            notes: { type: ["string", "null"], maxLength: 1000 },
            total_rupiah: { type: "integer", minimum: 0, maximum: 1000000000 },
            pricing_note: { type: ["string", "null"], maxLength: 500 },
            customer_link_code: str,
          },
          ["customer_name", "whatsapp_number", "whatsapp_opt_in", "weight_grams", "service_id", "estimated_ready_at", "total_rupiah"],
        ),
        responses: {
          "201": okRes("Pesanan dibuat (header X-Idempotent-Replay: true bila replay)"),
          "400": err("VALIDATION_ERROR"),
          "404": err("SERVICE_NOT_FOUND"),
          "409": err("IDEMPOTENCY_KEY_REUSED"),
          "422": err("CUSTOMER_LINK_INVALID"),
        },
      }),
      get: op("Pesanan", "Daftar pesanan (customer: milik sendiri)", true, { parameters: listParams }),
    },
    "/orders/{id}": {
      get: op("Pesanan", "Detail pesanan + timeline + next_action", true, {
        parameters: [idParam],
        responses: { "404": err("ORDER_NOT_FOUND (termasuk pesanan milik pelanggan lain)") },
      }),
    },
    "/orders/{id}/timeline": { get: op("Pesanan", "Timeline pesanan", true, { parameters: [idParam] }) },
    "/orders/{id}/label": {
      get: op("Pesanan", "Data label QR (cashier)", true, {
        parameters: [idParam],
        responses: { "404": err("ORDER_NOT_FOUND") },
      }),
    },
    "/orders/{id}/print-events": {
      post: op("Pesanan", "Catat hasil cetak label (cashier)", true, {
        parameters: [idParam, idem],
        requestBody: body({ outcome: { type: "string", enum: ["printed", "failed"] }, device_label: { type: "string", maxLength: 100 } }, ["outcome"]),
        responses: { "201": okRes("Tercatat") },
      }),
    },
    "/orders/resolve-qr": {
      post: op("Operasional", "Resolve QR ke pesanan (operational)", true, {
        requestBody: body({ qr_payload: { type: "string", maxLength: 256 } }, ["qr_payload"]),
        responses: { "400": err("QR bukan kode order"), "404": err("ORDER_NOT_FOUND") },
      }),
    },
    "/operations/queue": {
      get: op("Operasional", "Antrean operasional (meta.total_active)", true, {
        parameters: [
          { name: "status", in: "query", schema: ref("OrderStatus") },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100 } },
          { name: "cursor", in: "query", schema: str },
        ],
      }),
    },
    "/orders/{id}/transitions": {
      post: op("Operasional", "Majukan status satu tahap (operational)", true, {
        parameters: [idParam, idem],
        requestBody: body({ to_status: ref("OrderStatus"), expected_version: { type: "integer", minimum: 1 }, note: { type: "string", maxLength: 500 } }, ["to_status", "expected_version"]),
        responses: { "409": err("ORDER_VERSION_CONFLICT / INVALID_STATUS_TRANSITION / ORDER_FINALIZED") },
      }),
    },
    "/orders/{id}/completion": {
      post: op("Operasional", "Selesai dan serahkan (cashier/operational)", true, {
        parameters: [idParam, idem],
        requestBody: body({ expected_version: { type: "integer", minimum: 1 } }, ["expected_version"]),
        responses: { "409": err("ORDER_VERSION_CONFLICT / INVALID_STATUS_TRANSITION / ORDER_FINALIZED") },
      }),
    },
    "/orders/{id}/customer-link": {
      post: op("Pesanan", "Tautkan order walk-in ke akun (cashier)", true, {
        parameters: [idParam, idem],
        requestBody: body({ customer_link_code: str, expected_version: { type: "integer", minimum: 1 } }, ["customer_link_code", "expected_version"]),
        responses: {
          "409": err("ORDER_FINALIZED / CUSTOMER_ALREADY_LINKED / ORDER_VERSION_CONFLICT / IDEMPOTENCY_KEY_REUSED"),
          "422": err("CUSTOMER_LINK_INVALID"),
        },
      }),
    },
    "/orders/{id}/payment": {
      post: op("Pembayaran", "Catat pelunasan (cashier)", true, {
        parameters: [idParam, idem],
        requestBody: body(
          {
            amount_rupiah: { type: "integer", minimum: 0 },
            method: { type: "string", enum: ["cash", "manual_transfer"] },
            reference: { type: ["string", "null"], maxLength: 100 },
            expected_version: { type: "integer", minimum: 1 },
          },
          ["amount_rupiah", "method", "expected_version"],
        ),
        responses: {
          "201": okRes("Pelunasan tercatat"),
          "409": err("ORDER_FINALIZED / PAYMENT_ALREADY_RECORDED / ORDER_VERSION_CONFLICT"),
          "422": err("PAYMENT_AMOUNT_MISMATCH"),
        },
      }),
    },
    "/orders/{id}/notification-status": { get: op("Pesanan", "Status notifikasi WhatsApp", true, { parameters: [idParam] }) },
    "/history": { get: op("Pesanan", "Riwayat (customer: milik sendiri)", true, { parameters: listParams }) },
    "/owner/reports/daily": {
      get: op("Owner", "Ringkasan keuangan harian", true, { parameters: [{ name: "date", in: "query", schema: { type: "string", format: "date" } }] }),
    },
    "/owner/reports/staff-productivity": {
      get: op("Owner", "Produktivitas petugas", true, { parameters: [{ name: "date", in: "query", schema: { type: "string", format: "date" } }] }),
    },
  },
};
