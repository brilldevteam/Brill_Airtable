import { newId } from "@brill/shared";
import type { FastifyInstance } from "fastify";
import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import { baseAccess } from "./access";
import { hashToken, requireUser } from "./auth";
import { postJson } from "./automations";
import type { Db } from "./db";
import { HttpError } from "./errors";
import { bus, type ChangeEvent } from "./realtime";

/**
 * Developer access:
 *  - Personal API tokens ("Authorization: Bearer brl_…"). A token acts as its owner, with exactly
 *    the owner's permissions. Only a hash is stored, so a token is shown once, when it is made.
 *    Tokens can't change account settings or create more tokens (that needs a real sign-in).
 *  - Webhooks per base (optionally one table). After a change, a small signed JSON message is POSTed:
 *    ids only, never record data — the receiver fetches what it needs through the API with its token.
 */

const MAX_TOKENS = 20;
const MAX_WEBHOOKS = 20;
const DISABLE_AFTER_FAILURES = 20;

export function registerDeveloper(app: FastifyInstance, db: Db, opts: { allowLoopbackWebhooks?: boolean }) {
  // Tokens are for data, not for account or token management.
  app.addHook("onRequest", async (req) => {
    if (req.viaToken && (req.url.startsWith("/api/tokens") || (req.url.startsWith("/api/auth/") && !req.url.startsWith("/api/auth/me")))) {
      throw new HttpError(403, "API tokens can't be used for this — sign in to the app instead");
    }
  });

  app.get("/api/tokens", async (req) => {
    const user = requireUser(req);
    const rows = await db.query<{ id: string; name: string; prefix: string; created_at: string; last_used_at: string | null }>(
      `SELECT id, name, prefix, created_at, last_used_at FROM api_tokens WHERE user_id=$1 ORDER BY created_at DESC`, [user.id],
    );
    return {
      tokens: rows.map((r) => ({
        id: r.id, name: r.name, prefix: r.prefix,
        createdAt: new Date(r.created_at).toISOString(), lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
      })),
    };
  });

  app.post("/api/tokens", async (req) => {
    const user = requireUser(req);
    const body = z.object({ name: z.string().trim().min(1).max(80) }).parse(req.body);
    const count = await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM api_tokens WHERE user_id=$1`, [user.id]);
    if ((count?.n ?? 0) >= MAX_TOKENS) throw new HttpError(400, `You can have up to ${MAX_TOKENS} tokens — delete one you no longer use`);
    const token = "brl_" + randomBytes(30).toString("base64url");
    const id = newId("tok");
    await db.query(`INSERT INTO api_tokens (id, user_id, name, token_hash, prefix) VALUES ($1,$2,$3,$4,$5)`, [
      id, user.id, body.name, hashToken(token), token.slice(0, 8),
    ]);
    // The only time the full token is ever shown.
    return { id, name: body.name, token };
  });

  app.delete("/api/tokens/:id", async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    const r = await db.query(`DELETE FROM api_tokens WHERE id=$1 AND user_id=$2 RETURNING id`, [id, user.id]);
    if (!r.length) throw new HttpError(404, "Token not found");
    return { ok: true };
  });

  // ---------------- webhooks ----------------
  const urlSchema = z.string().trim().url().max(500).refine((u) => /^https?:\/\//i.test(u), "Use an http or https address");
  interface Row {
    id: string; base_id: string; table_id: string | null; url: string; secret: string; active: boolean;
    last_status: number | null; last_error: string | null; last_at: string | null; failures: number;
  }
  const out = (r: Row) => ({
    id: r.id, baseId: r.base_id, tableId: r.table_id, url: r.url, secret: r.secret, active: r.active,
    lastStatus: r.last_status, lastError: r.last_error, lastAt: r.last_at ? new Date(r.last_at).toISOString() : null,
  });

  app.get("/api/bases/:baseId/webhooks", async (req) => {
    const user = requireUser(req);
    const { baseId } = req.params as { baseId: string };
    await baseAccess(db, user.id, baseId, "creator");
    const rows = await db.query<Row>(`SELECT * FROM webhooks WHERE base_id=$1 ORDER BY created_at`, [baseId]);
    return { webhooks: rows.map(out) };
  });

  app.post("/api/bases/:baseId/webhooks", async (req) => {
    const user = requireUser(req);
    const { baseId } = req.params as { baseId: string };
    const body = z.object({ url: urlSchema, tableId: z.string().nullable().optional() }).parse(req.body);
    await baseAccess(db, user.id, baseId, "creator");
    if (body.tableId && !(await db.one(`SELECT 1 FROM tables WHERE id=$1 AND base_id=$2`, [body.tableId, baseId]))) throw new HttpError(400, "That table isn't in this base");
    const count = await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM webhooks WHERE base_id=$1`, [baseId]);
    if ((count?.n ?? 0) >= MAX_WEBHOOKS) throw new HttpError(400, `A base can have up to ${MAX_WEBHOOKS} webhooks`);
    const id = newId("whk");
    await db.query(`INSERT INTO webhooks (id, base_id, table_id, url, secret, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [
      id, baseId, body.tableId ?? null, body.url, "whsec_" + randomBytes(24).toString("base64url"), user.id,
    ]);
    return { webhook: out((await db.one<Row>(`SELECT * FROM webhooks WHERE id=$1`, [id]))!) };
  });

  const own = async (req: { user?: { id: string }; params: unknown }) => {
    const user = requireUser(req as any);
    const { id } = req.params as { id: string };
    const w = await db.one<Row>(`SELECT * FROM webhooks WHERE id=$1`, [id]);
    if (!w) throw new HttpError(404, "Webhook not found");
    await baseAccess(db, user.id, w.base_id, "creator");
    return w;
  };

  app.patch("/api/webhooks/:id", async (req) => {
    const w = await own(req as any);
    const body = z.object({ active: z.boolean().optional(), url: urlSchema.optional() }).parse(req.body);
    await db.query(
      `UPDATE webhooks SET active=COALESCE($2,active), url=COALESCE($3,url), failures = CASE WHEN $2 THEN 0 ELSE failures END WHERE id=$1`,
      [w.id, body.active ?? null, body.url ?? null],
    );
    return { webhook: out((await db.one<Row>(`SELECT * FROM webhooks WHERE id=$1`, [w.id]))!) };
  });

  app.delete("/api/webhooks/:id", async (req) => {
    const w = await own(req as any);
    await db.query(`DELETE FROM webhooks WHERE id=$1`, [w.id]);
    return { ok: true };
  });

  /** Send a sample message so people can check their endpoint. */
  app.post("/api/webhooks/:id/test", async (req) => {
    const w = await own(req as any);
    const r = await deliver(w, { event: "test", baseId: w.base_id, tableId: w.table_id ?? undefined });
    return { ok: r.ok, status: r.status, error: r.error };
  });

  // ---------------- delivery ----------------
  const deliver = async (w: Row, e: { event: string; baseId: string; tableId?: string; recordId?: string }) => {
    const body = JSON.stringify({ ...e, at: new Date().toISOString(), webhookId: w.id });
    const sig = "sha256=" + createHmac("sha256", w.secret).update(body).digest("hex");
    let status: number | null = null;
    let error: string | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        // postJson stringifies; send the parsed body so the bytes match what was signed.
        status = await postJson(w.url, JSON.parse(body), !!opts.allowLoopbackWebhooks, { "x-brill-signature": sig, "x-brill-event": e.event });
        error = status >= 400 ? `The endpoint answered ${status}` : null;
      } catch (err) {
        status = null;
        error = (err as Error).message;
      }
      if (!error) break;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 3000));
    }
    const ok = !error;
    await db.query(
      `UPDATE webhooks SET last_status=$2, last_error=$3, last_at=now(), failures = CASE WHEN $4 THEN 0 ELSE failures + 1 END,
         active = CASE WHEN $4 THEN active WHEN failures + 1 >= $5 THEN false ELSE active END WHERE id=$1`,
      [w.id, status, error, ok, DISABLE_AFTER_FAILURES],
    ).catch(() => undefined);
    return { ok, status, error };
  };

  const onChange = (e: ChangeEvent) => {
    if (e.scope !== "records" && e.scope !== "schema") return;
    const event = e.scope === "records" ? `records.${e.verb ?? "updated"}` : "schema.changed";
    void (async () => {
      try {
        const hooks = await db.query<Row>(
          `SELECT * FROM webhooks WHERE base_id=$1 AND active AND (table_id IS NULL OR table_id=$2)`, [e.baseId, e.tableId ?? ""],
        );
        await Promise.all(hooks.map((w) => deliver(w, { event, baseId: e.baseId, tableId: e.tableId, recordId: e.recordId })));
      } catch (err) {
        app.log.warn(err, "webhook delivery");
      }
    })();
  };
  bus.on("change", onChange);
  app.addHook("onClose", async () => { bus.off("change", onChange); });
}
