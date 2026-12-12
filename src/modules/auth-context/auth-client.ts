import { z } from "zod";
import { AppError } from "../../shared/errors.ts";

/** Verified identity returned by the existing auth service's GET /api/v1/auth/me. */
export interface AuthProfile {
  id: string;
  name: string | null;
}

export interface AuthClient {
  /** Validates an access token online. Throws AppError mapped per spec §5.3. */
  me(accessToken: string, requestId: string): Promise<AuthProfile>;
  /** True when the auth service readiness endpoint answers 2xx. */
  ready(): Promise<boolean>;
}

const meSchema = z.object({
  data: z.object({
    user: z.object({
      id: z.uuid(),
      name: z.string().nullable().optional(),
    }),
  }),
});

const errorSchema = z.object({ error: z.object({ code: z.string() }) });

async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const parsed = errorSchema.safeParse(await res.json());
    return parsed.success ? parsed.data.error.code : undefined;
  } catch {
    return undefined;
  }
}

export function createHttpAuthClient(opts: { baseUrl: string; timeoutMs: number; readinessPath: string }): AuthClient {
  const meUrl = `${opts.baseUrl}/api/v1/auth/me`;
  const readyUrl = `${opts.baseUrl}${opts.readinessPath}`;

  return {
    async me(accessToken, requestId) {
      let res: Response;
      try {
        res = await fetch(meUrl, {
          method: "GET",
          headers: { Authorization: `Bearer ${accessToken}`, "X-Request-ID": requestId, Accept: "application/json" },
          redirect: "manual", // never forward the bearer token to another host
          signal: AbortSignal.timeout(opts.timeoutMs),
        });
      } catch {
        throw new AppError("AUTH_SERVICE_UNAVAILABLE");
      }

      if (res.status === 200) {
        let body: unknown;
        try {
          body = await res.json();
        } catch {
          throw new AppError("AUTH_SERVICE_UNAVAILABLE");
        }
        const parsed = meSchema.safeParse(body);
        if (!parsed.success) throw new AppError("AUTH_SERVICE_UNAVAILABLE");
        return { id: parsed.data.data.user.id.toLowerCase(), name: parsed.data.data.user.name ?? null };
      }
      if (res.status === 401) {
        throw new AppError((await errorCode(res)) === "ACCESS_TOKEN_EXPIRED" ? "ACCESS_TOKEN_EXPIRED" : "UNAUTHENTICATED");
      }
      if (res.status === 403 && (await errorCode(res)) === "ACCOUNT_DISABLED") throw new AppError("ACCOUNT_DISABLED");
      if (res.status === 429) {
        const ra = res.headers.get("retry-after");
        throw new AppError("RATE_LIMITED", undefined, ra && /^\d{1,5}$/.test(ra) ? { "Retry-After": ra } : undefined);
      }
      // Timeouts, 5xx, redirects, and any off-contract status.
      throw new AppError("AUTH_SERVICE_UNAVAILABLE");
    },

    async ready() {
      try {
        const res = await fetch(readyUrl, { redirect: "manual", signal: AbortSignal.timeout(opts.timeoutMs) });
        return res.ok;
      } catch {
        return false;
      }
    },
  };
}
