import type { ContentfulStatusCode } from "hono/utils/http-status";

const CATALOG = {
  VALIDATION_ERROR: [400, "Data yang dikirim tidak valid."],
  ACCESS_TOKEN_EXPIRED: [401, "Sesi kedaluwarsa. Perbarui token lalu coba lagi."],
  UNAUTHENTICATED: [401, "Autentikasi diperlukan."],
  ACCOUNT_DISABLED: [403, "Akun dinonaktifkan."],
  FORBIDDEN: [403, "Anda tidak memiliki akses untuk aksi ini."],
  NOT_FOUND: [404, "Sumber daya tidak ditemukan."],
  ORDER_NOT_FOUND: [404, "Pesanan tidak ditemukan."],
  SERVICE_NOT_FOUND: [404, "Layanan tidak tersedia."],
  ORDER_VERSION_CONFLICT: [409, "Pesanan sudah diperbarui. Muat ulang sebelum melanjutkan."],
  INVALID_STATUS_TRANSITION: [409, "Tahap status tidak berurutan."],
  ORDER_FINALIZED: [409, "Pesanan sudah selesai dan tidak dapat diubah."],
  PAYMENT_ALREADY_RECORDED: [409, "Pelunasan sudah tercatat."],
  CUSTOMER_ALREADY_LINKED: [409, "Pesanan sudah tertaut ke akun pelanggan."],
  IDEMPOTENCY_KEY_REUSED: [409, "Idempotency-Key sudah dipakai untuk permintaan berbeda."],
  LINK_CODE_REISSUE_REQUIRED: [409, "Terbitkan kode penghubung baru."],
  CUSTOMER_LINK_INVALID: [422, "Kode penghubung tidak valid."],
  PAYMENT_AMOUNT_MISMATCH: [422, "Nominal tidak sama dengan total pesanan."],
  PAYLOAD_TOO_LARGE: [413, "Ukuran permintaan terlalu besar."],
  UNSUPPORTED_MEDIA_TYPE: [415, "Gunakan Content-Type application/json."],
  RATE_LIMITED: [429, "Terlalu banyak permintaan. Coba lagi nanti."],
  AUTH_SERVICE_UNAVAILABLE: [503, "Layanan autentikasi tidak tersedia. Coba lagi."],
  SERVICE_UNAVAILABLE: [503, "Layanan sedang tidak tersedia. Coba lagi."],
  INTERNAL_ERROR: [500, "Terjadi kesalahan pada server."],
} as const satisfies Record<string, readonly [number, string]>;

export type ErrorCode = keyof typeof CATALOG;

export class AppError extends Error {
  readonly status: ContentfulStatusCode;
  constructor(
    readonly code: ErrorCode,
    readonly fields?: Record<string, string>,
    readonly headers?: Record<string, string>,
    message?: string,
  ) {
    const [status, msg] = CATALOG[code];
    super(message ?? msg);
    this.status = status as ContentfulStatusCode;
  }
}
