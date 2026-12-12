/**
 * WhatsApp provider adapter contract (spec §15.3):
 * send(...) → accepted (+ provider_message_id) or a typed error transient/permanent/ambiguous.
 */
export type SendResult =
  | { outcome: "accepted"; providerMessageId: string | null; httpStatus: number | null }
  | { outcome: "transient"; errorCode: string; httpStatus: number | null; retryAfterMs?: number }
  | { outcome: "permanent"; errorCode: string; httpStatus: number | null }
  | { outcome: "ambiguous"; errorCode: string; httpStatus: number | null };

export interface SendRequest {
  notificationId: string;
  recipient: string;
  templateKey: string;
  templateVersion: string;
  parameters: Record<string, unknown>;
  text: string;
}

export interface WhatsAppAdapter {
  readonly name: string;
  /** True when the provider deduplicates on our idempotency reference, so a resend after an ambiguous attempt is safe. */
  readonly deduplicates: boolean;
  send(req: SendRequest): Promise<SendResult>;
}

/** Indonesian message bodies per event (spec §15.1). Minimal data only. */
export function renderMessage(templateKey: string, p: Record<string, unknown>): string {
  const no = String(p.order_number ?? "");
  switch (templateKey) {
    case "order_diterima": {
      const eta = typeof p.estimated_ready_at === "string" ? formatJakarta(p.estimated_ready_at) : "-";
      return `WashTrace: Pesanan ${no} (${String(p.service_name ?? "")}) sudah kami terima. Estimasi selesai ${eta} WIB.`;
    }
    case "status_berubah":
      return `WashTrace: Status pesanan ${no} kini "${String(p.status_label ?? p.status ?? "")}".`;
    case "siap_diambil":
      return `WashTrace: Pesanan ${no} sudah siap diambil. Terima kasih!`;
    case "selesai":
      return `WashTrace: Pesanan ${no} telah diserahkan. Terima kasih telah menggunakan layanan kami.`;
    default:
      return `WashTrace: Pembaruan pesanan ${no}.`;
  }
}

function formatJakarta(isoString: string): string {
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(isoString));
}

/**
 * Generic HTTPS webhook adapter. POSTs JSON to WHATSAPP_API_BASE_URL with a Bearer token and
 * `Idempotency-Key: <notification id>`. Fits a relay such as n8n or a provider with a JSON API.
 * Response mapping:
 *   2xx → accepted (body.message_id / body.id used as provider_message_id when present)
 *   408/425/429/5xx → transient (Retry-After honoured)
 *   other 4xx → permanent
 *   timeout after the request was sent → ambiguous (provider may have accepted it)
 *   connection failure before sending → transient
 */
export function createWebhookAdapter(opts: {
  url: string;
  token: string;
  senderId: string | null;
  timeoutMs: number;
  deduplicates: boolean;
}): WhatsAppAdapter {
  return {
    name: "webhook",
    deduplicates: opts.deduplicates,
    async send(req) {
      let res: Response;
      try {
        res = await fetch(opts.url, {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(opts.timeoutMs),
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${opts.token}`,
            "Idempotency-Key": req.notificationId,
          },
          body: JSON.stringify({
            notification_id: req.notificationId,
            to: req.recipient,
            sender_id: opts.senderId,
            template_key: req.templateKey,
            template_version: req.templateVersion,
            parameters: req.parameters,
            text: req.text,
          }),
        });
      } catch (e) {
        const name = (e as Error)?.name;
        if (name === "TimeoutError" || name === "AbortError") return { outcome: "ambiguous", errorCode: "TIMEOUT", httpStatus: null };
        return { outcome: "transient", errorCode: "NETWORK_ERROR", httpStatus: null };
      }

      if (res.status >= 200 && res.status < 300) {
        let id: string | null = null;
        try {
          const b = (await res.json()) as Record<string, unknown>;
          const v = b.message_id ?? b.id;
          if (typeof v === "string" || typeof v === "number") id = String(v).slice(0, 200);
        } catch {}
        return { outcome: "accepted", providerMessageId: id, httpStatus: res.status };
      }
      if (res.status === 429 || res.status === 408 || res.status === 425 || res.status >= 500) {
        const ra = res.headers.get("retry-after");
        const retryAfterMs = ra && /^\d{1,6}$/.test(ra) ? Number(ra) * 1000 : undefined;
        return { outcome: "transient", errorCode: `HTTP_${res.status}`, httpStatus: res.status, retryAfterMs };
      }
      return { outcome: "permanent", errorCode: `HTTP_${res.status}`, httpStatus: res.status };
    },
  };
}
