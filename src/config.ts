import { z } from "zod";

const bool = z
  .enum(["true", "false"])
  .default("false")
  .transform((v) => v === "true");

const schema = z.object({
  APP_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_PATH: z.string().min(1).default("./data/washtrace.sqlite"),
  BUSINESS_TIMEZONE: z.string().default("Asia/Jakarta"),
  GOOGLE_CLIENT_ID: z.string().min(1).default("719232078562-peh3gpa6k56mphkb9iltrummgbkqc4p7.apps.googleusercontent.com"),
  AUTH_BASE_URL: z.url(),
  AUTH_ISSUER: z.string().min(1),
  AUTH_ME_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  AUTH_READINESS_PATH: z.string().startsWith("/").default("/api/v1/health/ready"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  MAX_JSON_BYTES: z.coerce.number().int().positive().default(32768),
  LINK_CODE_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  IDEMPOTENCY_RETENTION_DAYS: z.coerce.number().int().positive().default(7),
  NOTIFICATION_ENABLED: bool,
  NOTIFICATION_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  WHATSAPP_PROVIDER: z.enum(["webhook"]).optional(),
  WHATSAPP_API_BASE_URL: z.url().optional(),
  WHATSAPP_API_TOKEN: z.string().min(1).optional(),
  WHATSAPP_SENDER_ID: z.string().min(1).optional(),
  WHATSAPP_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
  WHATSAPP_DEDUPLICATES: bool,
  API_RATE_LIMIT_PER_USER_MINUTE: z.coerce.number().int().positive().default(180),
  MUTATION_RATE_LIMIT_PER_USER_MINUTE: z.coerce.number().int().positive().default(60),
  ENABLE_DOCS: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // Treat empty env values as unset so optional settings can be left blank.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ""));
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Konfigurasi tidak valid: ${issues}`);
  }
  const cfg = parsed.data;
  if (cfg.APP_ENV === "production" && !cfg.AUTH_BASE_URL.startsWith("https://")) {
    throw new Error("AUTH_BASE_URL wajib HTTPS di production");
  }
  if (cfg.NOTIFICATION_ENABLED) {
    if (!cfg.WHATSAPP_PROVIDER) throw new Error("WHATSAPP_PROVIDER wajib bila NOTIFICATION_ENABLED=true");
    if (!cfg.WHATSAPP_API_BASE_URL || !cfg.WHATSAPP_API_TOKEN) {
      throw new Error("WHATSAPP_API_BASE_URL dan WHATSAPP_API_TOKEN wajib bila NOTIFICATION_ENABLED=true");
    }
    if (cfg.APP_ENV === "production" && !cfg.WHATSAPP_API_BASE_URL.startsWith("https://")) {
      throw new Error("WHATSAPP_API_BASE_URL wajib HTTPS di production");
    }
  }
  // Normalise: root URL without trailing slash.
  cfg.AUTH_BASE_URL = cfg.AUTH_BASE_URL.replace(/\/+$/, "");
  return cfg;
}
