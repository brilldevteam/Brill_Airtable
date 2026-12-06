import type { Table } from "@brill/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Send, Trash2, Webhook, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api } from "../api";

/** Webhooks for a base: a signed message is sent to your URL whenever records or fields change. */
export function WebhooksDialog({ baseId, tables, onClose }: { baseId: string; tables: Table[]; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["webhooks", baseId], queryFn: () => api.webhooks(baseId) });
  const [url, setUrl] = useState("");
  const [tableId, setTableId] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["webhooks", baseId] });
  const add = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try { await api.createWebhook(baseId, url.trim(), tableId || null); setUrl(""); await refresh(); } catch (x) { setErr((x as Error).message); }
  };
  const tableName = (id: string | null) => (id ? tables.find((t) => t.id === id)?.name ?? "A table" : "All tables");
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal import-modal">
        <div className="modal-head">
          <div className="modal-icon"><Webhook size={18} /></div>
          <div>
            <h3>Webhooks</h3>
            <p className="modal-sub">
              When records or fields change, we POST a small JSON message (event, base, table and record ids — never the data itself) to your URL,
              signed with the secret in the <code>X-Brill-Signature</code> header (HMAC-SHA256). Fetch the record with an API token.
            </p>
          </div>
        </div>
        {(q.data?.webhooks ?? []).map((w) => (
          <div key={w.id} className="acct-section" style={{ gap: 6 }}>
            <div className="row" style={{ gap: 8, alignItems: "center" }}>
              <b style={{ flex: 1, overflowWrap: "anywhere" }}>{w.url}</b>
              <span className="muted small">{tableName(w.tableId)}</span>
              <label className="row small" style={{ gap: 4 }}>
                <input type="checkbox" checked={w.active} onChange={async (e) => { await api.setWebhookActive(w.id, e.target.checked); await refresh(); }} /> On
              </label>
              <button className="btn sm" title="Send a test message" onClick={async () => {
                const r = await api.testWebhook(w.id);
                setNote((n) => ({ ...n, [w.id]: r.ok ? `Test sent — answered ${r.status}` : `Failed: ${r.error}` }));
                await refresh();
              }}><Send size={14} /></button>
              <button className="btn sm danger" title="Delete" onClick={async () => { await api.deleteWebhook(w.id); await refresh(); }}><Trash2 size={14} /></button>
            </div>
            <div className="row small muted" style={{ gap: 6, alignItems: "center" }}>
              Secret: <code>{w.secret.slice(0, 10)}…</code>
              <button className="link" onClick={async () => { await navigator.clipboard.writeText(w.secret).catch(() => undefined); setCopied(w.id); setTimeout(() => setCopied(null), 1500); }}>
                {copied === w.id ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
              </button>
              {w.lastAt && <span>· last sent {new Date(w.lastAt).toLocaleString()}{w.lastError ? ` — ${w.lastError}` : w.lastStatus ? ` (${w.lastStatus})` : ""}</span>}
              {!w.active && w.lastError && <span style={{ color: "var(--danger, #c0392b)" }}>· paused after repeated failures</span>}
            </div>
            {note[w.id] && <div className="small">{note[w.id]}</div>}
          </div>
        ))}
        {q.data && q.data.webhooks.length === 0 && <div className="muted">No webhooks yet.</div>}
        <form className="row" style={{ gap: 8 }} onSubmit={add}>
          <input type="url" placeholder="https://example.com/hook" value={url} onChange={(e) => setUrl(e.target.value)} style={{ flex: 1 }} required />
          <select value={tableId} onChange={(e) => setTableId(e.target.value)} style={{ width: "auto" }}>
            <option value="">All tables</option>
            {tables.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <button className="btn primary" disabled={!url.trim()}>Add</button>
        </form>
        {err && <div className="error banner" style={{ margin: 0 }} onClick={() => setErr(null)}>{err} <X size={12} /></div>}
        <div className="modal-actions"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
