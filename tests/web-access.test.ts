import { afterEach, expect, test } from "bun:test";
import { setup } from "./helpers.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
test("verified Google owner grants and revokes employee access", async () => {
  const t = setup();
  const clientId = "719232078562-peh3gpa6k56mphkb9iltrummgbkqc4p7.apps.googleusercontent.com";
  globalThis.fetch = (async (input: string | URL | Request) => {
    const token = new URL(String(input)).searchParams.get("id_token");
    const email = token === "owner" ? "wastraceowner@gmail.com" : "employee@gmail.com";
    return Response.json({ sub: token, email, email_verified: "true", aud: token === "wrong" ? "other" : clientId, iss: "https://accounts.google.com", exp: Math.floor(Date.now()/1000)+300, name: token });
  }) as typeof fetch;
  const req = (path: string, token: string, opts: RequestInit = {}) => t.request(path, { ...opts, headers: { ...opts.headers, Authorization: `Google ${token}` } });
  try {
    expect((await req('/api/v1/me', 'wrong')).status).toBe(401);
    expect((await (await req('/api/v1/me', 'owner')).json()).data.role).toBe('owner');
    const employee = (await (await req('/api/v1/me', 'employee')).json()).data;
    expect(employee.role).toBe('customer');
    expect((await req('/api/v1/owner/employees', 'employee')).status).toBe(403);
    const update = (role: string, status = 'active') => req(`/api/v1/owner/employees/${employee.id}`, 'owner', {method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({role,status})});
    expect((await update('cashier')).status).toBe(200);
    expect((await (await req('/api/v1/me', 'employee')).json()).data.role).toBe('cashier');
    expect((await update('owner')).status).toBe(400);
    expect((await update('customer', 'disabled')).status).toBe(200);
    expect((await req('/api/v1/me', 'employee')).status).toBe(403);
    expect(t.db.query('SELECT * FROM audit_logs WHERE action = ?').all('employee.access_updated')).toHaveLength(2);
  } finally { t.cleanup(); }
});
