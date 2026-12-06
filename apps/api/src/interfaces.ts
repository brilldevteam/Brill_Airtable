import {
  COMPUTED_TYPES, defaultViewConfig, interfaceConfigSchema, newId, viewConfigSchema,
  type CellValue, type Field, type InterfaceConfig, type InterfaceData, type InterfacePage,
} from "@brill/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { baseAccess, checkFieldEdits, checkRecordAccess, RANK, tableAccess } from "./access";
import { requireUser } from "./auth";
import type { Db } from "./db";
import { HttpError } from "./errors";
import { computeAllForRecord, Schema, writeCells } from "./links";
import { portalTables } from "./portal";
import { displayData, fieldIdsOf, givenKeys, loadFields, prepareCells, toRecord } from "./routes";
import { buildViewQuery } from "./viewQuery";

/**
 * Interfaces: pages a creator designs over one table. The data endpoints send only the fields an interface lists
 * and only let people change the fields it marks editable — so a published interface is safe to show a client
 * even though the table has internal columns. For portal guests the usual "only records that name you" rule applies on top.
 */

interface Row { id: string; base_id: string; name: string; published: boolean; config: unknown; position: number; updated_at: string }
const toPage = (r: Row): InterfacePage => ({
  id: r.id, baseId: r.base_id, name: r.name, published: r.published, position: r.position,
  config: interfaceConfigSchema.parse(r.config ?? {}), updatedAt: new Date(r.updated_at).toISOString(),
});

/** Types that can't be typed into from an interface (computed, or needing pickers a client can't use). */
const readOnlyType = (f: Field) => COMPUTED_TYPES.has(f.type);

export function registerInterfaces(app: FastifyInstance, db: Db) {
  async function pageFor(userId: string, id: string) {
    const row = await db.one<Row>(`SELECT * FROM interfaces WHERE id=$1`, [id]);
    if (!row) throw new HttpError(404, "Not found");
    const access = await baseAccess(db, userId, row.base_id, "read");
    // Clients only ever see published interfaces.
    if (access.guest && !row.published) throw new HttpError(404, "Not found");
    return { row, access };
  }

  /** The config's references must belong to its table; drops nothing silently — it refuses. */
  async function validate(baseId: string, config: InterfaceConfig) {
    if (!config.tableId) return;
    if (!(await db.one(`SELECT 1 FROM tables WHERE id=$1 AND base_id=$2`, [config.tableId, baseId]))) throw new HttpError(400, "Choose a table in this base");
    if (config.viewId && !(await db.one(`SELECT 1 FROM views WHERE id=$1 AND table_id=$2`, [config.viewId, config.tableId]))) {
      throw new HttpError(400, "That view isn't in the chosen table");
    }
    const ids = new Set((await loadFields(db, config.tableId)).map((f) => f.id));
    const used = [config.titleFieldId, ...config.cardFieldIds, ...config.fields.map((f) => f.fieldId)].filter((x): x is string => !!x);
    if (used.some((id) => !ids.has(id))) throw new HttpError(400, "A chosen field isn't in the table");
  }

  /** Portal guests are limited to their own records; staff (and guests while the portal is off) see everything the view shows. */
  async function scopeFor(userId: string, baseId: string, tableId: string, guest: boolean) {
    if (!guest) return undefined;
    const open = await portalTables(db, baseId);
    if (!open) return undefined;
    const pt = open.get(tableId);
    if (!pt) throw new HttpError(404, "Not found");
    return { fieldId: pt.fieldId, userId, fieldName: pt.fieldName };
  }

  app.get("/api/bases/:baseId/interfaces", async (req) => {
    const user = requireUser(req);
    const { baseId } = req.params as { baseId: string };
    const access = await baseAccess(db, user.id, baseId, "read");
    const rows = await db.query<Row>(
      `SELECT * FROM interfaces WHERE base_id=$1 ${access.guest ? "AND published" : ""} ORDER BY position, created_at`, [baseId],
    );
    return { interfaces: rows.map(toPage) };
  });

  app.post("/api/bases/:baseId/interfaces", async (req) => {
    const user = requireUser(req);
    const { baseId } = req.params as { baseId: string };
    await baseAccess(db, user.id, baseId, "creator");
    const body = z.object({ name: z.string().trim().min(1).max(120), config: interfaceConfigSchema.optional() }).parse(req.body);
    let config = body.config ?? interfaceConfigSchema.parse({});
    if (!body.config) {
      // A starting point: the first table, its first few fields, all read-only.
      const t = await db.one<{ id: string; primary_field_id: string }>(`SELECT id, primary_field_id FROM tables WHERE base_id=$1 ORDER BY position, id LIMIT 1`, [baseId]);
      if (t) {
        const fields = (await loadFields(db, t.id)).filter((f) => f.type !== "attachment");
        config = interfaceConfigSchema.parse({
          tableId: t.id, titleFieldId: t.primary_field_id,
          cardFieldIds: fields.filter((f) => f.id !== t.primary_field_id).slice(0, 3).map((f) => f.id),
          fields: fields.slice(0, 12).map((f) => ({ fieldId: f.id, editable: false })),
        });
      }
    }
    await validate(baseId, config);
    const pos = await db.one<{ n: number }>(`SELECT COALESCE(MAX(position)+1,0)::int AS n FROM interfaces WHERE base_id=$1`, [baseId]);
    const row = await db.one<Row>(
      `INSERT INTO interfaces (id, base_id, name, config, position, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [newId("ifc"), baseId, body.name, JSON.stringify(config), pos!.n, user.id],
    );
    return { interface: toPage(row!) };
  });

  app.patch("/api/interfaces/:id", async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const cur = await db.one<Row>(`SELECT * FROM interfaces WHERE id=$1`, [id]);
    if (!cur) throw new HttpError(404, "Not found");
    const access = await baseAccess(db, user.id, cur.base_id, "creator");
    if (access.guest) throw new HttpError(403, "You don't have permission to do that");
    const body = z.object({ name: z.string().trim().min(1).max(120).optional(), published: z.boolean().optional(), config: interfaceConfigSchema.optional() }).parse(req.body);
    if (body.config) await validate(cur.base_id, body.config);
    const row = await db.one<Row>(
      `UPDATE interfaces SET name=COALESCE($2,name), published=COALESCE($3,published), config=COALESCE($4,config), updated_at=now() WHERE id=$1 RETURNING *`,
      [id, body.name ?? null, body.published ?? null, body.config ? JSON.stringify(body.config) : null],
    );
    return { interface: toPage(row!) };
  });

  app.delete("/api/interfaces/:id", async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const cur = await db.one<Row>(`SELECT * FROM interfaces WHERE id=$1`, [id]);
    if (!cur) throw new HttpError(404, "Not found");
    const access = await baseAccess(db, user.id, cur.base_id, "creator");
    if (access.guest) throw new HttpError(403, "You don't have permission to do that");
    await db.query(`DELETE FROM interfaces WHERE id=$1`, [id]);
    return { ok: true };
  });

  /** The records this interface shows, trimmed to the fields it lists. */
  app.get("/api/interfaces/:id/data", async (req): Promise<InterfaceData> => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { row, access } = await pageFor(user.id, id);
    const config = interfaceConfigSchema.parse(row.config ?? {});
    if (!config.tableId) throw new HttpError(400, "This interface has no table yet");
    const scope = await scopeFor(user.id, row.base_id, config.tableId, access.guest);
    const all = await loadFields(db, config.tableId);
    const wanted = new Set([config.titleFieldId, ...config.cardFieldIds, ...config.fields.map((f) => f.fieldId)].filter((x): x is string => !!x));
    const shown = all.filter((f) => wanted.has(f.id));
    const v = config.viewId ? await db.one<{ config: unknown }>(`SELECT config FROM views WHERE id=$1 AND table_id=$2`, [config.viewId, config.tableId]) : null;
    const { sql, params } = buildViewQuery(config.tableId, all, v ? viewConfigSchema.parse(v.config ?? {}) : defaultViewConfig(), scope);
    const records = (await db.query(sql, params)).map(toRecord).map((r) => ({
      ...r, cells: Object.fromEntries(shown.map((f) => [f.id, r.cells[f.id] ?? null])),
    }));
    const canEdit = RANK[access.role] >= RANK.editor;
    const ownerKey = scope?.fieldId;
    const editable = !canEdit ? [] : config.fields
      .filter((f) => f.editable)
      .map((f) => all.find((x) => x.id === f.fieldId))
      .filter((f): f is Field => !!f && !readOnlyType(f) && f.id !== ownerKey && !(access.guest && f.type === "link") && (!access.guest || f.options.editAccess !== "team"))
      .map((f) => f.id);
    return {
      fields: config.fields.length || config.cardFieldIds.length || config.titleFieldId
        ? shown.map((f) => ({ id: f.id, name: f.name, type: f.type, options: f.options as Record<string, unknown> })) : [],
      editableFieldIds: editable,
      canCreate: canEdit && config.allowCreate,
      records,
      ...(await displayData(db, shown, records)),
    };
  });

  /** Only fields the interface marks editable can be changed through it. */
  async function editableFor(config: InterfaceConfig, tableId: string) {
    const all = await loadFields(db, tableId);
    return new Set(config.fields.filter((f) => f.editable).map((f) => all.find((x) => x.id === f.fieldId)).filter((f): f is Field => !!f && !readOnlyType(f)).map((f) => f.id));
  }

  app.patch("/api/interfaces/:id/records/:recordId", async (req) => {
    const user = requireUser(req);
    const { id, recordId } = req.params as { id: string; recordId: string };
    const { row, access } = await pageFor(user.id, id);
    const config = interfaceConfigSchema.parse(row.config ?? {});
    if (!config.tableId) throw new HttpError(400, "This interface has no table yet");
    const body = z.object({ cells: z.record(z.unknown()) }).parse(req.body);
    const tableId = config.tableId;
    const scope = await scopeFor(user.id, row.base_id, tableId, access.guest);
    const rec = await db.one(`SELECT 1 FROM records WHERE id=$1 AND table_id=$2 AND deleted_at IS NULL`, [recordId, tableId]);
    if (!rec) throw new HttpError(404, "Not found");
    if (scope && !(await db.one(`SELECT 1 FROM records WHERE id=$1 AND cells->$2 @> to_jsonb($3::text)`, [recordId, scope.fieldId, user.id]))) throw new HttpError(404, "Not found");
    const ok = await editableFor(config, tableId);
    const bad = Object.keys(body.cells).filter((k) => !ok.has(k));
    if (bad.length) throw new HttpError(403, "This interface doesn't let you change that");
    const tAccess = await tableAccess(db, user.id, tableId, "editor");
    const record = await db.tx(async (t) => {
      const patch = await prepareCells(t, tableId, body.cells);
      await checkFieldEdits(t, tAccess, tableId, Object.keys(patch));
      await writeCells(t, new Schema(t), user.id, tableId, recordId, patch);
      return toRecord(await t.one(`SELECT * FROM records WHERE id=$1`, [recordId]));
    });
    app.automations.recordChanged({ tableId, recordId, kind: "updated", fieldIds: await fieldIdsOf(db, tableId, Object.keys(body.cells)) });
    return { record: { ...record, cells: Object.fromEntries(Object.keys(body.cells).map((k) => [k, record.cells[k] ?? null])) } };
  });

  app.post("/api/interfaces/:id/records", async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const { row, access } = await pageFor(user.id, id);
    const config = interfaceConfigSchema.parse(row.config ?? {});
    if (!config.tableId || !config.allowCreate) throw new HttpError(403, "This interface doesn't let you add records");
    const body = z.object({ cells: z.record(z.unknown()).default({}) }).parse(req.body ?? {});
    const tableId = config.tableId;
    const scope = await scopeFor(user.id, row.base_id, tableId, access.guest);
    const ok = await editableFor(config, tableId);
    if (Object.keys(body.cells).some((k) => !ok.has(k))) throw new HttpError(403, "This interface doesn't let you set that");
    const tAccess = await tableAccess(db, user.id, tableId, "editor");
    await checkRecordAccess(db, tAccess, tableId, "add");
    const cellsIn: Record<string, unknown> = { ...body.cells };
    if (scope) cellsIn[scope.fieldId] = [user.id]; // a client's new record belongs to them
    const record = await db.tx(async (t) => {
      const cells = await prepareCells(t, tableId, cellsIn, { create: true });
      await checkFieldEdits(t, tAccess, tableId, givenKeys(cells).filter((k) => k !== scope?.fieldId));
      const rid = newId("rec");
      await t.query(`INSERT INTO records (id, table_id, cells, created_by, updated_by) VALUES ($1,$2,'{}',$3,$3)`, [rid, tableId, user.id]);
      const schema = new Schema(t);
      await writeCells(t, schema, user.id, tableId, rid, cells, "create");
      await computeAllForRecord(t, schema, tableId, rid);
      return toRecord(await t.one(`SELECT * FROM records WHERE id=$1`, [rid]));
    });
    req.changeTarget = { baseId: row.base_id, tableId, recordId: record.id, scope: "records" };
    app.automations.recordChanged({ tableId, recordId: record.id, kind: "created", fieldIds: await fieldIdsOf(db, tableId, Object.keys(cellsIn)) });
    return { id: record.id };
  });
}
