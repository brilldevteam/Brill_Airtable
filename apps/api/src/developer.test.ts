import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app";
import { openDb, type Db } from "./db";
import { logMailer } from "./mail";

let db: Db;
let app: ReturnType<typeof buildApp>;
let sid: string;
let baseId: string;
let tableId: string;
const received: { headers: http.IncomingHttpHeaders; body: string }[] = [];
let sink: http.Server;
let sinkUrl: string;

const asUser = (m: string, u: string, p?: unknown) => app.inject({ method: m as any, url: u, payload: p as any, cookies: { brill_sid: sid } });
const withToken = (token: string, m: string, u: string, p?: unknown) =>
  app.inject({ method: m as any, url: u, payload: p as any, headers: { authorization: `Bearer ${token}` } });

beforeAll(async () => {
  sink = http.createServer((req, res) => {
    const r = req as NodeJS.ReadableStream & http.IncomingMessage;
    let body = "";
    r.on("data", (c: Buffer) => (body += c));
    r.on("end", () => { received.push({ headers: r.headers, body }); res.end("ok"); });
  });
  await new Promise<void>((r) => sink.listen(0, "127.0.0.1", r));
  sinkUrl = `http://127.0.0.1:${(sink.address() as any).port}/hook`;
  db = await openDb("memory://");
  app = buildApp(db, { filesDir: mkdtempSync(join(tmpdir(), "brill-dev-")), mailer: logMailer({ quiet: true }), allowLoopbackWebhooks: true });
  await app.ready();
  const r = await app.inject({ method: "POST", url: "/api/auth/register", payload: { email: "dev@studio.test", name: "Dev", password: "test-pass-2026" } });
  sid = r.cookies.find((c) => c.name === "brill_sid")!.value;
  const ws = (await asUser("GET", "/api/workspaces")).json().workspaces[0].id;
  const b = (await asUser("POST", `/api/workspaces/${ws}/bases`, { name: "API base" })).json();
  baseId = b.base.id;
  tableId = b.firstTableId;
});
afterAll(async () => {
  await app.close();
  await db.close();
  sink.close();
});

describe("API tokens", () => {
  it("a token works like its owner, is shown once, and can be revoked", async () => {
    const made = (await asUser("POST", "/api/tokens", { name: "Zapier" })).json();
    expect(made.token).toMatch(/^brl_/);
    const list = (await asUser("GET", "/api/tokens")).json().tokens;
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(made.token);

    const me = await withToken(made.token, "GET", "/api/auth/me");
    expect(me.json().user.email).toBe("dev@studio.test");
    const rec = await withToken(made.token, "POST", `/api/tables/${tableId}/records`, { cells: { Name: "From the API" } });
    expect(rec.statusCode).toBe(200);

    // Not for account or token management.
    expect((await withToken(made.token, "POST", "/api/tokens", { name: "more" })).statusCode).toBe(403);
    expect((await withToken(made.token, "POST", "/api/auth/logout", {})).statusCode).toBe(403);
    expect((await withToken("brl_" + "x".repeat(40), "GET", "/api/workspaces")).statusCode).toBe(401);

    expect((await asUser("DELETE", `/api/tokens/${made.id}`)).statusCode).toBe(200);
    expect((await withToken(made.token, "GET", "/api/workspaces")).statusCode).toBe(401);
  });
});

describe("webhooks", () => {
  it("sends a signed message when records change, and can be paused", async () => {
    const w = (await asUser("POST", `/api/bases/${baseId}/webhooks`, { url: sinkUrl })).json().webhook;
    expect(w.secret).toMatch(/^whsec_/);
    expect((await asUser("POST", `/api/bases/${baseId}/webhooks`, { url: "ftp://nope" })).statusCode).toBe(400);

    const test = (await asUser("POST", `/api/webhooks/${w.id}/test`, {})).json();
    expect(test).toMatchObject({ ok: true, status: 200 });

    received.length = 0;
    const rec = (await asUser("POST", `/api/tables/${tableId}/records`, { cells: { Name: "Hello" } })).json().record;
    await expect.poll(() => received.length, { timeout: 4000 }).toBeGreaterThan(0);
    const got = received[0];
    expect(got.headers["x-brill-event"]).toBe("records.created");
    expect(got.headers["x-brill-signature"]).toBe("sha256=" + createHmac("sha256", w.secret).update(got.body).digest("hex"));
    expect(JSON.parse(got.body)).toMatchObject({ event: "records.created", baseId, tableId });
    expect(got.body).not.toContain("Hello"); // ids only, never record data
    void rec;

    expect((await asUser("PATCH", `/api/webhooks/${w.id}`, { active: false })).statusCode).toBe(200);
    received.length = 0;
    await asUser("POST", `/api/tables/${tableId}/records`, { cells: { Name: "Quiet" } });
    await new Promise((r) => setTimeout(r, 300));
    expect(received).toHaveLength(0);
    expect((await asUser("DELETE", `/api/webhooks/${w.id}`)).statusCode).toBe(200);
  });
});

describe("timeline view", () => {
  it("is created with a start date, end date and colour picked from the table's fields", async () => {
    await asUser("POST", `/api/tables/${tableId}/fields`, { name: "Start", type: "date" });
    await asUser("POST", `/api/tables/${tableId}/fields`, { name: "End", type: "date" });
    const v = (await asUser("POST", `/api/tables/${tableId}/views`, { name: "Plan", type: "timeline" })).json().view;
    expect(v.type).toBe("timeline");
    const t = (await asUser("GET", `/api/tables/${tableId}`)).json();
    const byName = (n: string) => t.fields.find((f: any) => f.name === n).id;
    expect(v.config.dateFieldId).toBe(byName("Start"));
    expect(v.config.endDateFieldId).toBe(byName("End"));
  });
});
