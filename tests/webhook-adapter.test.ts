import { afterAll, beforeAll, expect, test } from "bun:test";
import { createWebhookAdapter, renderMessage } from "../src/modules/notifications/adapter.ts";

let server: ReturnType<typeof Bun.serve>;
let lastHeaders: Headers | null = null;
let lastBody: any = null;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      lastHeaders = req.headers;
      lastBody = await req.json();
      const mode = new URL(req.url).pathname.slice(1);
      if (mode === "ok") return Response.json({ message_id: "wamid-1" });
      if (mode === "busy") return new Response("", { status: 429, headers: { "Retry-After": "30" } });
      if (mode === "bad") return new Response("", { status: 400 });
      if (mode === "slow") {
        await Bun.sleep(300);
        return Response.json({});
      }
      return new Response("", { status: 500 });
    },
  });
});
afterAll(() => server.stop(true));

const adapter = (path: string, timeoutMs = 2000) =>
  createWebhookAdapter({ url: `http://localhost:${server.port}/${path}`, token: "secret", senderId: null, timeoutMs, deduplicates: false });

const req = {
  notificationId: "11111111-1111-4111-8111-111111111111",
  recipient: "+6281234567890",
  templateKey: "siap_diambil",
  templateVersion: "1",
  parameters: { order_number: "ORD-0001" },
  text: renderMessage("siap_diambil", { order_number: "ORD-0001" }),
};

test("2xx → accepted with provider id; sends bearer + idempotency key", async () => {
  expect(await adapter("ok").send(req)).toEqual({ outcome: "accepted", providerMessageId: "wamid-1", httpStatus: 200 });
  expect(lastHeaders?.get("authorization")).toBe("Bearer secret");
  expect(lastHeaders?.get("idempotency-key")).toBe(req.notificationId);
  expect(lastBody).toMatchObject({ to: "+6281234567890", template_key: "siap_diambil" });
  expect(lastBody.text).toContain("ORD-0001");
});

test("429 → transient with Retry-After; 5xx → transient; 4xx → permanent; timeout → ambiguous", async () => {
  expect(await adapter("busy").send(req)).toMatchObject({ outcome: "transient", retryAfterMs: 30_000 });
  expect(await adapter("err").send(req)).toMatchObject({ outcome: "transient", errorCode: "HTTP_500" });
  expect(await adapter("bad").send(req)).toMatchObject({ outcome: "permanent", errorCode: "HTTP_400" });
  expect(await adapter("slow", 50).send(req)).toMatchObject({ outcome: "ambiguous", errorCode: "TIMEOUT" });
});

test("connection refused → transient", async () => {
  const a = createWebhookAdapter({ url: "http://127.0.0.1:1/x", token: "t", senderId: null, timeoutMs: 1000, deduplicates: false });
  expect(await a.send(req)).toMatchObject({ outcome: "transient", errorCode: "NETWORK_ERROR" });
});
