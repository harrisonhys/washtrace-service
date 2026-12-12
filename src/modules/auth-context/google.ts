import { z } from "zod";
import { AppError } from "../../shared/errors.ts";

const claims = z.object({ sub: z.string().min(1).max(255), email: z.email().max(320), email_verified: z.union([z.literal("true"), z.literal(true)]), aud: z.string(), iss: z.enum(["accounts.google.com", "https://accounts.google.com"]), exp: z.coerce.number(), name: z.string().optional() });

/** Google's tokeninfo endpoint verifies the signature; independently enforce audience and expiry. */
export async function verifyGoogleToken(token: string, clientId: string) {
  let response: Response;
  try {
    response = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`, { redirect: "error", signal: AbortSignal.timeout(5000) });
  } catch { throw new AppError("AUTH_SERVICE_UNAVAILABLE"); }
  if (response.status === 400 || response.status === 401) throw new AppError("UNAUTHENTICATED");
  if (!response.ok) throw new AppError("AUTH_SERVICE_UNAVAILABLE");
  let body: unknown;
  try { body = await response.json(); } catch { throw new AppError("AUTH_SERVICE_UNAVAILABLE"); }
  const result = claims.safeParse(body);
  if (!result.success || result.data.aud !== clientId || result.data.exp * 1000 <= Date.now()) throw new AppError("UNAUTHENTICATED");
  return result.data;
}
