import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import { AppError } from "./errors.ts";
import type { AppEnv } from "./types.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string) => UUID_RE.test(v);

export const requestId: MiddlewareHandler<AppEnv> = async (c, next) => {
  const incoming = c.req.header("x-request-id");
  const id = incoming && isUuid(incoming) ? incoming.toLowerCase() : crypto.randomUUID();
  c.set("requestId", id);
  c.header("X-Request-ID", id);
  await next();
};

/** Business and auth responses must never be cached across accounts (spec §5.3, §10). */
export const noStore: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
};

export function ok<T>(c: Context<AppEnv>, data: T, status: ContentfulStatusCode = 200, meta?: unknown) {
  return c.json({ data, ...(meta !== undefined ? { meta } : {}), request_id: c.get("requestId") }, status);
}

export function errorBody(c: Context<AppEnv>, err: AppError) {
  return {
    error: { code: err.code, message: err.message, ...(err.fields ? { fields: err.fields } : {}) },
    request_id: c.get("requestId"),
  };
}

/** Parse a JSON body against a strict schema. Rejects non-JSON content types and unknown fields. */
export async function readJson<S extends z.ZodType>(c: Context<AppEnv>, schema: S): Promise<z.infer<S>> {
  const ct = c.req.header("content-type") ?? "";
  if (!ct.toLowerCase().startsWith("application/json")) throw new AppError("UNSUPPORTED_MEDIA_TYPE");
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError("VALIDATION_ERROR", { body: "JSON tidak valid" });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join(".") || "body";
      fields[key] ??= issue.message;
    }
    throw new AppError("VALIDATION_ERROR", fields);
  }
  return parsed.data;
}

export const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
