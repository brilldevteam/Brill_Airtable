import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { baseAccess } from "./access";
import { requireUser } from "./auth";
import type { Db } from "./db";
import { HttpError } from "./errors";

/**
 * Client portal. When a base's portal is on, people invited to just that base ("guests", e.g. clients) get a
 * locked-down view:
 *  - only tables that name a person field for them are visible, and only the records where that field
 *    names the guest — the filtering happens in SQL, so nothing else is ever sent;
 *  - new records they create are assigned to them, and they can't change that field;
 *  - everything not on the allow-list below (dashboards, trash, other tables' data, link pickers, batch
 *    import, ...) is refused. Deny by default: a new endpoint is closed to portal guests until added here.
 * Team members (workspace members) are never affected.
 */

declare module "fastify" {
  interface FastifyRequest {
    /** Set for portal guests on table-scoped requests: only records whose person field names this user. */
    portalRestrict?: { fieldId: string; userId: string };
  }
}

/** Routes a portal guest may use (method + route pattern). */
const ALLOW = new Set([
  "GET /api/bases/:baseId", "GET /api/bases/:baseId/collaborators", "GET /api/bases/:baseId/events",
  "GET /api/bases/:baseId/logo/:name", "POST /api/bases/:baseId/opened",
  "GET /api/tables/:tableId", "GET /api/views/:viewId/records", "GET /api/views/:viewId/export.csv",
  "POST /api/tables/:tableId/records", "PATCH /api/records/:recordId", "DELETE /api/records/:recordId",
  "GET /api/records/:recordId/comments", "POST /api/records/:recordId/comments", "DELETE /api/record-comments/:commentId",
  "GET /api/records/:recordId/history",
  "GET /api/bases/:baseId/interfaces", "GET /api/interfaces/:id/data", "PATCH /api/interfaces/:id/records/:recordId", "POST /api/interfaces/:id/records",
  "POST /api/tables/:tableId/attachments", "GET /api/attachments/:id/:name",
]);

export interface PortalTable { fieldId: string; fieldName: string }

/** Tables set up for the portal (with a valid person field), or null when the base's portal is off. */
export async function portalTables(db: Db, baseId: string): Promise<Map<string, PortalTable> | null> {
  const b = await db.one<{ portal: boolean }>(`SELECT portal FROM bases WHERE id=$1`, [baseId]);
  if (!b?.portal) return null;
  const rows = await db.query<{ table_id: string; field_id: string; name: string }>(
    `SELECT t.id AS table_id, f.id AS field_id, f.name FROM tables t JOIN fields f ON f.id = t.portal_field_id AND f.table_id = t.id AND f.type = 'user'
     WHERE t.base_id=$1`, [baseId],
  );
  return new Map(rows.map((r) => [r.table_id, { fieldId: r.field_id, fieldName: r.name }]));
}

export function registerPortal(app: FastifyInstance, db: Db) {
  const one = async (sql: string, args: unknown[]) => db.one<Record<string, string>>(sql, args);

  app.addHook("preHandler", async (req) => {
    if (!req.user || !req.url.startsWith("/api/")) return;
    const p = (req.params ?? {}) as Record<string, string>;
    const url = req.routeOptions.url ?? "";
    let tableId: string | undefined = p.tableId;
    let recordId: string | undefined = p.recordId;
    let baseId: string | undefined = p.baseId;
    if (recordId) {
      const r = await one(`SELECT table_id FROM records WHERE id=$1`, [recordId]);
      tableId = r?.table_id;
    } else if (p.commentId && url.startsWith("/api/record-comments")) {
      const r = await one(`SELECT r.id, r.table_id FROM record_comments c JOIN records r ON r.id = c.record_id WHERE c.id=$1`, [p.commentId]);
      recordId = r?.id; tableId = r?.table_id;
    } else if (p.commentId && url.startsWith("/api/attachment-comments")) {
      tableId = (await one(`SELECT a.table_id FROM attachment_comments c JOIN attachments a ON a.id = c.attachment_id WHERE c.id=$1`, [p.commentId]))?.table_id;
    } else if (p.viewId) {
      tableId = (await one(`SELECT table_id FROM views WHERE id=$1`, [p.viewId]))?.table_id;
    } else if (p.fieldId) {
      tableId = (await one(`SELECT table_id FROM fields WHERE id=$1`, [p.fieldId]))?.table_id;
    } else if (p.id) {
      if (url.startsWith("/api/attachments")) tableId = (await one(`SELECT table_id FROM attachments WHERE id=$1`, [p.id]))?.table_id;
      else if (url.startsWith("/api/interfaces")) baseId = (await one(`SELECT base_id FROM interfaces WHERE id=$1`, [p.id]))?.base_id;
      else if (url.startsWith("/api/dashboards")) baseId = (await one(`SELECT base_id FROM dashboards WHERE id=$1`, [p.id]))?.base_id;
      else if (url.startsWith("/api/automations")) baseId = (await one(`SELECT base_id FROM automations WHERE id=$1`, [p.id]))?.base_id;
      else if (url.startsWith("/api/webhooks")) baseId = (await one(`SELECT base_id FROM webhooks WHERE id=$1`, [p.id]))?.base_id;
    }
    if (!baseId && tableId) baseId = (await one(`SELECT base_id FROM tables WHERE id=$1`, [tableId]))?.base_id;
    if (!baseId) return;

    // Cheap exit for the common case: portal off.
    const flag = await one(`SELECT portal::text AS portal FROM bases WHERE id=$1`, [baseId]);
    if (flag?.portal !== "true") return;
    const access = await baseAccess(db, req.user.id, baseId, "read").catch(() => null);
    if (!access?.guest) return;

    if (!ALLOW.has(`${req.method} ${url}`)) throw new HttpError(403, "That isn't available in the client portal");
    if (!tableId) return;
    const open = (await portalTables(db, baseId))!;
    const pt = open.get(tableId);
    if (!pt) throw new HttpError(404, "Not found");
    req.portalRestrict = { fieldId: pt.fieldId, userId: req.user.id };

    const mine = (rid: string) => db.one(
      `SELECT 1 FROM records WHERE id=$1 AND table_id=$2 AND cells->$3 @> to_jsonb($4::text)`, [rid, tableId, pt.fieldId, req.user!.id],
    );
    if (recordId && !(await mine(recordId))) throw new HttpError(404, "Not found");

    // Files: their own uploads, or files on records they can see.
    if (req.method === "GET" && url === "/api/attachments/:id/:name") {
      const ok = await db.one(
        `SELECT 1 FROM attachments a WHERE a.id=$1 AND (a.created_by=$2 OR EXISTS (
           SELECT 1 FROM records r WHERE r.table_id=a.table_id AND r.deleted_at IS NULL AND r.cells->$3 @> to_jsonb($2::text) AND position(a.id in r.cells::text) > 0))`,
        [p.id, req.user.id, pt.fieldId],
      );
      if (!ok) throw new HttpError(404, "Not found");
    }

    // The person field decides who owns a record: it's set for them and they can't change it.
    const body = req.body as { cells?: Record<string, unknown> } | undefined;
    const keys = body?.cells ? Object.keys(body.cells) : [];
    const isOwnerKey = (k: string) => k === pt.fieldId || k.toLowerCase() === pt.fieldName.toLowerCase();
    if (req.method === "PATCH" && keys.some(isOwnerKey)) throw new HttpError(403, "You can't change who a record belongs to");
    if (req.method === "POST" && url === "/api/tables/:tableId/records") {
      const cells = { ...(body?.cells ?? {}) };
      for (const k of keys) if (isOwnerKey(k)) delete cells[k];
      cells[pt.fieldId] = [req.user.id];
      req.body = { ...(body ?? {}), cells };
    }
  });

  // ---------------- settings (creators and owners) ----------------
  const staff = async (req: Parameters<typeof requireUser>[0], baseId: string) => {
    const user = requireUser(req);
    const a = await baseAccess(db, user.id, baseId, "creator");
    if (a.guest) throw new HttpError(403, "You don't have permission to do that");
  };

  app.get("/api/bases/:baseId/portal", async (req) => {
    const { baseId } = req.params as { baseId: string };
    await staff(req, baseId);
    const base = await db.one<{ portal: boolean }>(`SELECT portal FROM bases WHERE id=$1`, [baseId]);
    const tables = await db.query<{ id: string; name: string; portal_field_id: string | null }>(
      `SELECT id, name, portal_field_id FROM tables WHERE base_id=$1 ORDER BY position, id`, [baseId],
    );
    const people = await db.query<{ id: string; table_id: string; name: string }>(
      `SELECT f.id, f.table_id, f.name FROM fields f JOIN tables t ON t.id = f.table_id WHERE t.base_id=$1 AND f.type='user' ORDER BY f.position`, [baseId],
    );
    return {
      enabled: !!base?.portal,
      tables: tables.map((t) => ({
        id: t.id, name: t.name,
        fieldId: people.some((f) => f.id === t.portal_field_id && f.table_id === t.id) ? t.portal_field_id : null,
        personFields: people.filter((f) => f.table_id === t.id).map((f) => ({ id: f.id, name: f.name })),
      })),
    };
  });

  app.put("/api/bases/:baseId/portal", async (req) => {
    const { baseId } = req.params as { baseId: string };
    await staff(req, baseId);
    const body = z.object({ enabled: z.boolean(), tables: z.record(z.string().nullable()).default({}) }).parse(req.body);
    await db.tx(async (t) => {
      for (const [tableId, fieldId] of Object.entries(body.tables)) {
        if (!(await t.one(`SELECT 1 FROM tables WHERE id=$1 AND base_id=$2`, [tableId, baseId]))) throw new HttpError(400, "That table isn't in this base");
        if (fieldId && !(await t.one(`SELECT 1 FROM fields WHERE id=$1 AND table_id=$2 AND type='user'`, [fieldId, tableId]))) {
          throw new HttpError(400, "Pick a Person field from that table");
        }
        await t.query(`UPDATE tables SET portal_field_id=$2 WHERE id=$1`, [tableId, fieldId]);
      }
      await t.query(`UPDATE bases SET portal=$2 WHERE id=$1`, [baseId, body.enabled]);
    });
    return { ok: true };
  });
}
