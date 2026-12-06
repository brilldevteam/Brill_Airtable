import { useQuery } from "@tanstack/react-query";
import { UserCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";

/**
 * Client portal settings. When on, people invited to just this base (clients) only see the tables you choose
 * here, and only the records whose Person field names them.
 */
export function PortalDialog({ baseId, onClose }: { baseId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["portal", baseId], queryFn: () => api.portal(baseId), gcTime: 0 });
  const [enabled, setEnabled] = useState(false);
  const [pick, setPick] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!q.data) return;
    setEnabled(q.data.enabled);
    setPick(Object.fromEntries(q.data.tables.map((t) => [t.id, t.fieldId ?? ""])));
  }, [q.data]);

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.setPortal(baseId, enabled, Object.fromEntries(Object.entries(pick).map(([t, f]) => [t, f || null])));
      onClose();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  const anyOpen = Object.values(pick).some(Boolean);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal import-modal">
        <div className="modal-head">
          <div className="modal-icon"><UserCheck size={18} /></div>
          <div>
            <h3>Client portal</h3>
            <p className="modal-sub">
              Invite a client to this base (Share → invite to this base only) and turn this on. They'll see only the tables below, and only the
              records where the Person field names them. They can edit and comment on their own records, but not see anyone else's, dashboards or other tables.
              Your team is never affected.
            </p>
          </div>
        </div>
        <label className="row" style={{ gap: 10, alignItems: "center" }}>
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <b>Limit clients to their own records</b>
        </label>
        {q.isLoading && <div className="spinner" />}
        {enabled && (q.data?.tables ?? []).map((t) => (
          <div key={t.id} className="import-map-row">
            <div className="import-col"><strong>{t.name}</strong></div>
            <div className="import-target">
              <select value={pick[t.id] ?? ""} onChange={(e) => setPick({ ...pick, [t.id]: e.target.value })}>
                <option value="">Hidden from clients</option>
                {t.personFields.map((f) => <option key={f.id} value={f.id}>Show records where “{f.name}” is the client</option>)}
              </select>
              {t.personFields.length === 0 && <span className="muted small">Add a Person field (e.g. “Client”) to this table first.</span>}
            </div>
          </div>
        ))}
        {enabled && !anyOpen && q.data && <div className="muted small">No table is shared yet, so clients will see an empty base.</div>}
        {err && <div className="error banner" style={{ margin: 0 }}>{err}</div>}
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || q.isLoading} onClick={save}>Save</button>
        </div>
      </div>
    </div>
  );
}
