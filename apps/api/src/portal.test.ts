import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app";
import { openDb, type Db } from "./db";
import { logMailer } from "./mail";

let db: Db;
let app: ReturnType<typeof buildApp>;
type Client = { id: string; call: (m: string, u: string, p?: unknown) => Promise<{ code: number; body: any; text: string }> };
async function signUp(email: string, name: string): Promise<Client> {
  const r = await app.inject({ method: "POST", url: "/api/auth/register", payload: { email, name, password: "test-pass-2026" } });
  const sid = r.cookies.find((c) => c.name === "brill_sid")!.value;
  return {
    id: r.json().user.id,
    call: async (m, u, p) => {
      const res = await app.inject({ method: m as any, url: u, payload: p as any, cookies: { brill_sid: sid } });
      let body: any = {};
      try { body = res.json(); } catch { /* not JSON (csv) */ }
      return { code: res.statusCode, body, text: res.body };
    },
  };
}

let owner: Client, acme: Client, zeta: Client;
let baseId: string, jobs: string, secrets: string, clientField: string, view: string;
let acmeRec: string, zetaRec: string;

beforeAll(async () => {
  db = await openDb("memory://");
  app = buildApp(db, { filesDir: mkdtempSync(join(tmpdir(), "brill-portal-")), mailer: logMailer({ quiet: true }) });
  await app.ready();
  owner = await signUp("owner@studio.test", "Olivia Owner");
  acme = await signUp("acme@client.test", "Acme Client");
  zeta = await signUp("zeta@client.test", "Zeta Client");
  const ws = (await owner.call("GET", "/api/workspaces")).body.workspaces[0].id;
  const b = (await owner.call("POST", `/api/workspaces/${ws}/bases`, { name: "Client work" })).body;
  baseId = b.base.id;
  jobs = b.firstTableId;
  secrets = (await owner.call("POST", `/api/bases/${baseId}/tables`, { name: "Internal costs" })).body.table.id;
  clientField = (await owner.call("POST", `/api/tables/${jobs}/fields`, { name: "Client", type: "user", options: { multiple: true } })).body.field.id;
  view = (await owner.call("GET", `/api/tables/${jobs}`)).body.views[0].id;
  for (const c of [acme, zeta]) await db.query(`INSERT INTO base_members (base_id, user_id, role) VALUES ($1,$2,'editor')`, [baseId, c.id]);
  acmeRec = (await owner.call("POST", `/api/tables/${jobs}/records`, { cells: { Name: "Acme reel", Client: [acme.id] } })).body.record.id;
  zetaRec = (await owner.call("POST", `/api/tables/${jobs}/records`, { cells: { Name: "Zeta poster", Client: [zeta.id] } })).body.record.id;
  await owner.call("POST", `/api/tables/${jobs}/records`, { cells: { Name: "Nobody's job" } });
  await owner.call("POST", `/api/tables/${secrets}/records`, { cells: { Name: "Secret margin" } });
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("client portal", () => {
  it("is off by default: guests see everything they could before", async () => {
    const recs = (await acme.call("GET", `/api/views/${view}/records`)).body.records;
    expect(recs.length).toBeGreaterThanOrEqual(3);
  });

  it("only creators set it up, and only with a Person field of that table", async () => {
    expect((await acme.call("GET", `/api/bases/${baseId}/portal`)).code).toBe(403);
    const bad = await owner.call("PUT", `/api/bases/${baseId}/portal`, { enabled: true, tables: { [jobs]: "fldNope" } });
    expect(bad.code).toBe(400);
    const ok = await owner.call("PUT", `/api/bases/${baseId}/portal`, { enabled: true, tables: { [jobs]: clientField } });
    expect(ok.code).toBe(200);
    const cfg = (await owner.call("GET", `/api/bases/${baseId}/portal`)).body;
    expect(cfg.enabled).toBe(true);
    expect(cfg.tables.find((t: any) => t.id === jobs).fieldId).toBe(clientField);
  });

  it("clients see only their tables and their own records", async () => {
    const base = (await acme.call("GET", `/api/bases/${baseId}`)).body;
    expect(base.portal).toBe(true);
    expect(base.tables.map((t: any) => t.id)).toEqual([jobs]);
    const recs = (await acme.call("GET", `/api/views/${view}/records`)).body.records;
    expect(recs.map((r: any) => r.id)).toEqual([acmeRec]);
    expect((await zeta.call("GET", `/api/views/${view}/records`)).body.records.map((r: any) => r.id)).toEqual([zetaRec]);
    const csv = (await acme.call("GET", `/api/views/${view}/export.csv`)).text;
    expect(csv).toContain("Acme reel");
    expect(csv).not.toContain("Zeta poster");
    // The team still sees everything.
    expect((await owner.call("GET", `/api/views/${view}/records`)).body.records.length).toBeGreaterThan(3);
  });

  it("clients can't reach other tables, other people's records, or team-only features", async () => {
    expect((await acme.call("GET", `/api/tables/${secrets}`)).code).toBe(404);
    expect((await acme.call("POST", `/api/tables/${secrets}/records`, { cells: { Name: "x" } })).code).toBe(404);
    expect((await acme.call("PATCH", `/api/records/${zetaRec}`, { cells: { Name: "hacked" } })).code).toBe(404);
    expect((await acme.call("DELETE", `/api/records/${zetaRec}`)).code).toBe(404);
    expect((await acme.call("GET", `/api/records/${zetaRec}/comments`)).code).toBe(404);
    expect((await acme.call("GET", `/api/records/${zetaRec}/history`)).code).toBe(404);
    expect((await acme.call("GET", `/api/bases/${baseId}/dashboards`)).code).toBe(403);
    expect((await acme.call("GET", `/api/bases/${baseId}/trash`)).code).toBe(403);
    expect((await acme.call("GET", `/api/tables/${jobs}/record-names`)).code).toBe(403);
    expect((await acme.call("POST", `/api/tables/${jobs}/records/batch`, { records: [] })).code).toBe(403);
  });

  it("clients can edit their own records, but not who they belong to; new records are theirs", async () => {
    expect((await acme.call("PATCH", `/api/records/${acmeRec}`, { cells: { Name: "Acme reel v2" } })).code).toBe(200);
    expect((await acme.call("PATCH", `/api/records/${acmeRec}`, { cells: { [clientField]: [zeta.id] } })).code).toBe(403);
    expect((await acme.call("PATCH", `/api/records/${acmeRec}`, { cells: { Client: [zeta.id] } })).code).toBe(403);
    const made = await acme.call("POST", `/api/tables/${jobs}/records`, { cells: { Name: "Acme asks", Client: [zeta.id] } });
    expect(made.code).toBe(200);
    expect(made.body.record.cells[clientField]).toEqual([acme.id]);
    const mine = (await acme.call("GET", `/api/views/${view}/records`)).body.records.map((r: any) => r.id);
    expect(mine).toContain(made.body.record.id);
    expect((await zeta.call("GET", `/api/views/${view}/records`)).body.records.map((r: any) => r.id)).not.toContain(made.body.record.id);
    expect((await acme.call("POST", `/api/records/${acmeRec}/comments`, { body: "Looks great" })).code).toBe(200);
  });

  it("turning it off restores the normal guest view", async () => {
    await owner.call("PUT", `/api/bases/${baseId}/portal`, { enabled: false, tables: {} });
    expect((await acme.call("GET", `/api/tables/${secrets}`)).code).toBe(200);
  });
});
