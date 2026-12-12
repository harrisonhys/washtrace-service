import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import type { Config } from "./config.ts";
import { docsRoutes } from "./docs/docs.routes.ts";
import { createAppUsersRepository } from "./modules/auth-context/app-users.repository.ts";
import type { AuthClient } from "./modules/auth-context/auth-client.ts";
import { requireAuth } from "./modules/auth-context/middleware.ts";
import { healthRoutes } from "./modules/health/health.routes.ts";
import { meRoutes } from "./modules/me/me.routes.ts";
import { notificationStatusRoutes } from "./modules/notifications/notifications.routes.ts";
import { historyRoutes, operationsRoutes, ordersReadRoutes } from "./modules/orders/orders.read.ts";
import { ordersRoutes } from "./modules/orders/orders.routes.ts";
import { ordersWorkflowRoutes } from "./modules/orders/orders.workflow.ts";
import { reportsRoutes } from "./modules/reports/reports.routes.ts";
import { servicesRoutes } from "./modules/services/services.routes.ts";
import { AppError } from "./shared/errors.ts";
import { errorBody, noStore, requestId } from "./shared/http.ts";
import { createIdempotencyStore } from "./shared/idempotency.ts";
import type { Logger } from "./shared/logger.ts";
import { createRateLimiter } from "./shared/rate-limit.ts";
import { webRoutes, employeeRoutes } from "./modules/web/web.routes.ts";
import type { AppEnv } from "./shared/types.ts";

export interface AppDeps {
  cfg: Config;
  db: Database;
  auth: AuthClient;
  logger: Logger;
}

export function createApp({ cfg, db, auth, logger }: AppDeps) {
  const app = new Hono<AppEnv>();
  const users = createAppUsersRepository(db);
  const idempotency = createIdempotencyStore(db, cfg.IDEMPOTENCY_RETENTION_DAYS);

  app.use(requestId);
  app.use(async (c, next) => {
    const start = performance.now();
    await next();
    logger.info("http_request", {
      request_id: c.get("requestId"),
      method: c.req.method,
      route: c.req.routePath, // template, not the raw URL (may contain search data)
      status: c.res.status,
      duration_ms: Math.round(performance.now() - start),
      actor_user_id: c.get("user")?.id,
    });
  });

  app.route("/", webRoutes(cfg.GOOGLE_CLIENT_ID));

  if (cfg.ENABLE_DOCS) app.route("/", docsRoutes());

  app.use("/api/*", secureHeaders());
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: cfg.MAX_JSON_BYTES,
      onError: () => {
        throw new AppError("PAYLOAD_TOO_LARGE");
      },
    }),
  );

  const api = new Hono<AppEnv>();
  api.route("/health", healthRoutes(db, auth));

  const authed = new Hono<AppEnv>();
  const limit = createRateLimiter();
  const isMutation = (m: string) => m !== "GET" && m !== "HEAD";
  authed.use(noStore);
  authed.use(requireAuth(auth, users, cfg.AUTH_ISSUER, db, cfg.GOOGLE_CLIENT_ID));
  // Per-user limits (spec §17.10).
  authed.use(limit("api", cfg.API_RATE_LIMIT_PER_USER_MINUTE));
  authed.use(limit("mutation", cfg.MUTATION_RATE_LIMIT_PER_USER_MINUTE, (m) => isMutation(m)));
  authed.use(limit("link_code", 5, (m, p) => m === "POST" && p.endsWith("/me/customer-link-codes")));
  authed.use(limit("resolve_qr", 60, (m, p) => m === "POST" && p.endsWith("/orders/resolve-qr")));

  const notificationsEnabled = cfg.NOTIFICATION_ENABLED;
  authed.route("/me", meRoutes({ db, users, idempotency, linkCodeTtlSeconds: cfg.LINK_CODE_TTL_SECONDS }));
  authed.route("/services", servicesRoutes(db));
  authed.route("/orders", ordersReadRoutes(db, cfg.BUSINESS_TIMEZONE));
  authed.route("/orders", ordersRoutes({ db, idempotency, notificationsEnabled }));
  authed.route("/orders", ordersWorkflowRoutes({ db, idempotency, notificationsEnabled }));
  authed.route("/orders", notificationStatusRoutes(db, notificationsEnabled));
  authed.route("/history", historyRoutes(db, cfg.BUSINESS_TIMEZONE));
  authed.route("/operations", operationsRoutes(db));
  authed.route("/owner/employees", employeeRoutes(db));
  authed.route("/owner/reports", reportsRoutes(db, cfg.BUSINESS_TIMEZONE));
  api.route("/", authed);

  app.route("/api/v1", api);

  app.notFound((c) => c.json(errorBody(c, new AppError("NOT_FOUND")), 404));
  app.onError((err, c) => {
    if (err instanceof AppError) {
      for (const [k, v] of Object.entries(err.headers ?? {})) c.header(k, v);
      c.header("Cache-Control", "no-store");
      return c.json(errorBody(c, err), err.status);
    }
    if (err instanceof Error && /SQLITE_BUSY|database is locked/i.test(err.message)) {
      return c.json(errorBody(c, new AppError("SERVICE_UNAVAILABLE")), 503);
    }
    logger.error("unhandled_error", { request_id: c.get("requestId"), name: (err as Error)?.name });
    return c.json(errorBody(c, new AppError("INTERNAL_ERROR")), 500);
  });

  return app;
}
