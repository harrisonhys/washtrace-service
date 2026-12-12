import { parseArgs } from "node:util";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db/connection.ts";
import { migrate, schemaUpToDate } from "./db/migrate.ts";
import { createHttpAuthClient } from "./modules/auth-context/auth-client.ts";
import { ROLES, type Role } from "./modules/auth-context/app-users.repository.ts";
import { isUuid } from "./shared/http.ts";
import { createLogger } from "./shared/logger.ts";
import { runBackup, runCleanup } from "./db/maintenance.ts";
import { createWebhookAdapter } from "./modules/notifications/adapter.ts";
import { createDispatcher, type Dispatcher } from "./modules/notifications/dispatcher.ts";

const USAGE = `Penggunaan: washtrace <command>
  serve                 Jalankan API
  migrate               Terapkan migrasi
  healthcheck           Cek /health/live lokal (exit 0/1)
  backup --output <path>  Snapshot konsisten (VACUUM INTO) + integrity/foreign key check + checksum
  cleanup               Hapus idempotensi/kode penghubung kedaluwarsa
  provision-role --auth-user-id <uuid> --role <role> --reason <teks> [--operator <ref>] [--shift <s>] [--station <s>]`;

function fail(msg: string): never {
  console.error(msg);
  process.exit(2);
}

async function main() {
  const [command = "serve", ...rest] = process.argv.slice(2);

  if (command === "healthcheck") {
    const port = Number(process.env.PORT ?? 3000);
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/health/live`, { signal: AbortSignal.timeout(2500) }).catch(() => null);
    process.exit(res?.ok ? 0 : 1);
  }

  const cfg = loadConfig();
  const logger = createLogger(cfg.LOG_LEVEL, cfg.APP_ENV);
  const db = openDatabase(cfg.DATABASE_PATH);

  switch (command) {
    case "migrate": {
      const n = migrate(db);
      console.log(`Migrasi diterapkan: ${n}`);
      db.close();
      return;
    }

    case "provision-role": {
      const { values } = parseArgs({
        args: rest,
        options: {
          "auth-user-id": { type: "string" },
          role: { type: "string" },
          reason: { type: "string" },
          operator: { type: "string" },
          shift: { type: "string" },
          station: { type: "string" },
        },
        strict: true,
      });
      const authUserId = values["auth-user-id"]?.toLowerCase();
      const role = values.role as Role | undefined;
      if (!authUserId || !isUuid(authUserId)) fail("--auth-user-id wajib UUID");
      if (!role || !ROLES.includes(role)) fail(`--role wajib salah satu: ${ROLES.join(", ")}`);
      const reason = values.reason?.trim();
      if (!reason) fail("--reason wajib diisi");
      if (!schemaUpToDate(db)) fail("Skema belum dimigrasi. Jalankan `migrate` dulu.");

      const user = db
        .query<{ id: string; role: string }, [string, string]>("SELECT id, role FROM app_users WHERE auth_issuer = ? AND auth_user_id = ?")
        .get(cfg.AUTH_ISSUER, authUserId);
      // The user must have signed in at least once so the identity is verified by the auth service.
      if (!user) fail("app_user belum ada. Pengguna harus login sekali (GET /me) sebelum diberi role.");

      const now = Date.now();
      db.transaction(() => {
        db.query(
          "UPDATE app_users SET role = ?, shift = COALESCE(?, shift), station = COALESCE(?, station), updated_at = ? WHERE id = ?",
        ).run(role, values.shift ?? null, values.station ?? null, now, user.id);
        db.query(
          `INSERT INTO audit_logs (id, actor_user_id, operator_reference, action, entity_type, entity_id, occurred_at, reason, metadata_json)
           VALUES (?, NULL, ?, 'role.provisioned', 'app_user', ?, ?, ?, ?)`,
        ).run(
          crypto.randomUUID(),
          values.operator ?? process.env.USER ?? "host-operator",
          user.id,
          now,
          reason,
          JSON.stringify({ from: user.role, to: role, shift: values.shift ?? null, station: values.station ?? null }),
        );
      }).immediate();
      console.log(`Role ${user.role} → ${role} untuk app_user ${user.id}`);
      db.close();
      return;
    }

    case "serve": {
      if (cfg.APP_ENV !== "production") migrate(db); // production runs `migrate` as a separate pre-start step
      else if (!schemaUpToDate(db)) fail("Skema belum dimigrasi. Jalankan `migrate` sebelum `serve`.");

      const auth = createHttpAuthClient({
        baseUrl: cfg.AUTH_BASE_URL,
        timeoutMs: cfg.AUTH_ME_TIMEOUT_MS,
        readinessPath: cfg.AUTH_READINESS_PATH,
      });
      const app = createApp({ cfg, db, auth, logger });
      const server = Bun.serve({ port: cfg.PORT, fetch: app.fetch });
      logger.info("server_started", { port: server.port });

      let dispatcher: Dispatcher | null = null;
      if (cfg.NOTIFICATION_ENABLED) {
        const adapter = createWebhookAdapter({
          url: cfg.WHATSAPP_API_BASE_URL!,
          token: cfg.WHATSAPP_API_TOKEN!,
          senderId: cfg.WHATSAPP_SENDER_ID ?? null,
          timeoutMs: cfg.WHATSAPP_TIMEOUT_MS,
          deduplicates: cfg.WHATSAPP_DEDUPLICATES,
        });
        dispatcher = createDispatcher({ db, adapter, logger, maxAttempts: cfg.NOTIFICATION_MAX_ATTEMPTS });
        dispatcher.start(1000);
        logger.info("dispatcher_started", { provider: adapter.name, deduplicates: adapter.deduplicates });
      }

      let stopping = false;
      const shutdown = async () => {
        if (stopping) return;
        stopping = true;
        logger.info("server_stopping");
        setTimeout(() => process.exit(1), 25_000).unref();
        await dispatcher?.stop(20_000); // stop claiming; wait for in-flight sends
        await server.stop(); // waits for in-flight requests
        db.close();
        process.exit(0);
      };
      process.on("SIGTERM", () => void shutdown());
      process.on("SIGINT", () => void shutdown());
      return;
    }

    case "backup": {
      const { values } = parseArgs({ args: rest, options: { output: { type: "string" } }, strict: true });
      if (!values.output) fail("--output <path> wajib diisi");
      const result = runBackup(db, values.output);
      console.log(JSON.stringify(result));
      db.close();
      return;
    }

    case "cleanup": {
      const result = runCleanup(db);
      console.log(JSON.stringify(result));
      db.close();
      return;
    }

    default:
      fail(USAGE);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
