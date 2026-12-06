import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app";
import { openDb, type Db } from "./db";
import { logMailer } from "./mail";

let db: Db;
let app: ReturnType<typeof buildApp>;
type Client = { id: string; call: (m: string, u: string, p?: unknown) => Promise<{ code: number; body: any }> };
async function signUp(email: string, name: string): Promise<Client> {
  const r = await app.inject({ method: "POST", url: "/api/auth/register", payload: { email, name, password: "test-pass-2026" } });
  const sid = r.cookies.find((c) => c.name === "brill_sid")!.value;
  return {
    id: r.json().user.id,
    call: async (m, u, p) => {
      const res = await app.inject({ method: m as any, url: u, payload: p as any, cookies: { brill_sid: sid } });
      let body: any = {};
      try { body = res.json(); } catch { /* empty */ }
      return { code: res.statusCode, body };
    },
  };
}

let owner: Client, acme: Client, zeta: Client;
let baseId: string, jobs: string, nameF: string, statusF: string, noteF: string, clientF: string, ifaceId: string;
let acmeRec: string, zetaRec: string;

beforeAll(async () => {
  db = await openDb("memory://");
  app = buildApp(db, { filesDir: mkdtempSync(join(tmpdir(), "brill-ifc-")), mailer: logMailer({ quiet: true }) });
  await app.ready();
  owner = await signUp("owner@studio.test", "Olivia Owner");
  acme = await signUp("acme@client.test", "Acme Client");
  zeta = await signUp("zeta@client.test", "Zeta Client");
  const ws = (await owner.call("GET", "/api/workspaces")).body.workspaces[0].id;
  const b = (await owner.call("POST", `/api/workspaces/${ws}/bases`, { name: "Client work" })).body;
  baseId = b.base.id;
  jobs = b.firstTableId;
  const mk = async (name: string, type: string, options?: unknown) => { const r = await owner.call("POST", `/api/tables/${jobs}/fields`, { name, type, options }); if (!r.body.field) throw new Error(JSON.stringify(r)); return r.body.field.id as string; };
  statusF = await mk("Stage", "singleLineText");
  noteF = await mk("Internal note", "longText");
  clientF = await mk("Client", "user", { multiple: true });
  nameF = (await owner.call("GET", `/api/tables/${jobs}`)).body.table.primaryFieldId;
  for (const c of [acme, zeta]) await db.query(`INSERT INTO base_members (base_id, user_id, role) VALUES ($1,$2,'editor')`, [baseId, c.id]);
  acmeRec = (await owner.call("POST", `/api/tables/${jobs}/records`, { cells: { Name: "Acme reel", Stage: "Draft", "Internal note": "margin 40%", Client: [acme.id] } })).body.record.id;
  zetaRec = (await owner.call("POST", `/api/tables/${jobs}/records`, { cells: { Name: "Zeta poster", Stage: "Draft", Client: [zeta.id] } })).body.record.id;
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("interfaces", () => {
  it("creators design one; a starter is made from the first table", async () => {
    expect((await acme.call("POST", `/api/bases/${baseId}/interfaces`, { name: "x" })).code).toBe(403);
    const r = await owner.call("POST", `/api/bases/${baseId}/interfaces`, { name: "Jobs" });
    expect(r.code).toBe(200);
    ifaceId = r.body.interface.id;
    expect(r.body.interface.published).toBe(false);
    expect(r.body.interface.config.tableId).toBe(jobs);
  });

  it("refuses fields from another table", async () => {
    const r = await owner.call("PATCH", `/api/interfaces/${ifaceId}`, { config: { tableId: jobs, fields: [{ fieldId: "fldNope", editable: true }] } });
    expect(r.code).toBe(400);
  });

  it("clients can't see it until it's published", async () => {
    await owner.call("PATCH", `/api/interfaces/${ifaceId}`, {
      config: { tableId: jobs, titleFieldId: nameF, cardFieldIds: [statusF], fields: [{ fieldId: nameF, editable: false }, { fieldId: statusF, editable: true }], allowCreate: true },
    });
    expect((await acme.call("GET", `/api/bases/${baseId}/interfaces`)).body.interfaces).toEqual([]);
    expect((await acme.call("GET", `/api/interfaces/${ifaceId}/data`)).code).toBe(404);
    await owner.call("PATCH", `/api/interfaces/${ifaceId}`, { published: true });
    expect((await acme.call("GET", `/api/bases/${baseId}/interfaces`)).body.interfaces.length).toBe(1);
  });

  it("sends only the listed fields", async () => {
    const d = (await owner.call("GET", `/api/interfaces/${ifaceId}/data`)).body;
    expect(d.fields.map((f: any) => f.id).sort()).toEqual([nameF, statusF].sort());
    for (const r of d.records) expect(Object.keys(r.cells).sort()).toEqual([nameF, statusF].sort());
    expect(JSON.stringify(d)).not.toContain("margin 40%");
    expect(d.editableFieldIds).toEqual([statusF]);
  });

  it("with the portal on, a client sees only their own records, still without hidden fields", async () => {
    await owner.call("PUT", `/api/bases/${baseId}/portal`, { enabled: true, tables: { [jobs]: clientF } });
    const d = (await acme.call("GET", `/api/interfaces/${ifaceId}/data`)).body;
    expect(d.records.map((r: any) => r.id)).toEqual([acmeRec]);
    expect(JSON.stringify(d)).not.toContain("margin 40%");
    expect(JSON.stringify(d)).not.toContain("Zeta poster");
  });

  it("clients can change only the fields marked editable, on their own records", async () => {
    expect((await acme.call("PATCH", `/api/interfaces/${ifaceId}/records/${acmeRec}`, { cells: { [statusF]: "Approved" } })).code).toBe(200);
    expect((await acme.call("PATCH", `/api/interfaces/${ifaceId}/records/${acmeRec}`, { cells: { [nameF]: "Renamed" } })).code).toBe(403);
    expect((await acme.call("PATCH", `/api/interfaces/${ifaceId}/records/${acmeRec}`, { cells: { [noteF]: "x" } })).code).toBe(403);
    expect((await acme.call("PATCH", `/api/interfaces/${ifaceId}/records/${acmeRec}`, { cells: { [clientF]: [zeta.id] } })).code).toBe(403);
    expect((await acme.call("PATCH", `/api/interfaces/${ifaceId}/records/${zetaRec}`, { cells: { [statusF]: "Hacked" } })).code).toBe(404);
    const rec = (await owner.call("GET", `/api/interfaces/${ifaceId}/data`)).body.records.find((r: any) => r.id === acmeRec);
    expect(rec.cells[statusF]).toBe("Approved");
  });

  it("clients can add a record when allowed — it belongs to them", async () => {
    const r = await acme.call("POST", `/api/interfaces/${ifaceId}/records`, { cells: { [nameF]: "Brief", [statusF]: "New" } });
    expect(r.code).toBe(403); // the name isn't editable
    const ok = await acme.call("POST", `/api/interfaces/${ifaceId}/records`, { cells: { [statusF]: "New" } });
    expect(ok.code).toBe(200);
    expect((await acme.call("GET", `/api/interfaces/${ifaceId}/data`)).body.records.map((x: any) => x.id)).toContain(ok.body.id);
    expect((await zeta.call("GET", `/api/interfaces/${ifaceId}/data`)).body.records.map((x: any) => x.id)).not.toContain(ok.body.id);
    await owner.call("PATCH", `/api/interfaces/${ifaceId}`, { config: { tableId: jobs, titleFieldId: nameF, fields: [{ fieldId: nameF }, { fieldId: statusF, editable: true }], allowCreate: false } });
    expect((await acme.call("POST", `/api/interfaces/${ifaceId}/records`, { cells: { [statusF]: "again" } })).code).toBe(403);
  });
});
