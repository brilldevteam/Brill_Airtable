import { COMPUTED_TYPES, cellToText, type Field, type InterfaceConfig, type InterfacePage, type RecordRow, type Table } from "@brill/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Eye, EyeOff, LayoutPanelLeft, Pencil, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../api";
import { RecordModal } from "./RecordModal";

/** One interface: a searchable list (or cards) of records, opening a form with just the fields the designer chose. */
export function InterfaceView({ page, tables, canDesign }: { page: InterfacePage; tables: Table[]; canDesign: boolean }) {
  const qc = useQueryClient();
  const key = ["interfaceData", page.id, page.updatedAt];
  const data = useQuery({ queryKey: key, queryFn: () => api.interfaceData(page.id), refetchInterval: 60_000, retry: false });
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [designing, setDesigning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cfg = page.config;
  const d = data.data;
  const byId = useMemo(() => new Map((d?.fields ?? []).map((f) => [f.id, f as unknown as Field])), [d]);
  const title = (r: RecordRow) => {
    const f = cfg.titleFieldId ? byId.get(cfg.titleFieldId) : undefined;
    return (f && cellToText(f, r.cells[f.id] ?? null, d?.labels)) || "Untitled";
  };
  const line = (r: RecordRow, id: string) => {
    const f = byId.get(id);
    return f ? (f.type === "checkbox" ? (r.cells[id] ? "✓ " + f.name : "") : cellToText(f, r.cells[id] ?? null, d?.labels)) : "";
  };
  const shown = (d?.records ?? []).filter((r) => {
    if (!search.trim()) return true;
    const hay = [title(r), ...cfg.cardFieldIds.map((id) => line(r, id))].join(" ").toLowerCase();
    return hay.includes(search.trim().toLowerCase());
  });
  const open = d?.records.find((r) => r.id === openId);
  const formFields = cfg.fields.map((f) => byId.get(f.fieldId)).filter((f): f is Field => !!f);
  const editable = new Set(d?.editableFieldIds ?? []);
  const reload = () => qc.invalidateQueries({ queryKey: ["interfaceData", page.id] });

  const save = async (recordId: string, patch: Record<string, unknown>) => {
    setError(null);
    qc.setQueryData(key, (cur: typeof d) => cur && { ...cur, records: cur.records.map((r) => (r.id === recordId ? { ...r, cells: { ...r.cells, ...patch } } : r)) });
    try {
      await api.interfaceSave(page.id, recordId, patch);
    } catch (e) { setError((e as Error).message); }
    await reload();
  };
  const add = async () => {
    setError(null);
    try {
      const { id } = await api.interfaceAdd(page.id);
      await reload();
      setOpenId(id);
    } catch (e) { setError((e as Error).message); }
  };

  return (
    <div className="ifc">
      <div className="dash-bar">
        <h2>{page.name}</h2>
        {canDesign && !page.published && <span className="ifc-draft"><EyeOff size={12} /> Draft — clients can't see it</span>}
        {canDesign && page.published && <span className="ifc-live"><Eye size={12} /> Published to clients</span>}
        <div className="spacer" />
        {canDesign && <button className="btn" onClick={() => setDesigning(true)}><Pencil size={14} /> Edit interface</button>}
      </div>
      {cfg.description && <p className="ifc-desc">{cfg.description}</p>}
      {error && <div className="error banner" style={{ margin: "0 24px" }} onClick={() => setError(null)}>{error}</div>}

      {!cfg.tableId ? (
        <div className="dash-empty"><LayoutPanelLeft size={26} /><strong>Not set up yet</strong><span>Choose a table and fields{canDesign ? " with Edit interface." : "."}</span></div>
      ) : data.isLoading ? (
        <div className="center"><div className="spinner" /></div>
      ) : data.error ? (
        <div className="error banner" style={{ margin: "0 24px" }}>{(data.error as Error).message}</div>
      ) : (
        <>
          <div className="ifc-tools">
            <div className="ifc-search"><Search size={14} /><input placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
            <span className="muted small">{shown.length} {shown.length === 1 ? "record" : "records"}</span>
            <div className="spacer" />
            {d?.canCreate && <button className="btn primary" onClick={add}><Plus size={15} /> Add</button>}
          </div>
          {shown.length === 0 ? (
            <div className="dash-empty"><strong>{search ? "Nothing matches" : "No records yet"}</strong></div>
          ) : (
            <div className={"ifc-items " + cfg.layout}>
              {shown.map((r) => (
                <button key={r.id} className="ifc-item" onClick={() => setOpenId(r.id)}>
                  <strong>{title(r)}</strong>
                  <span className="ifc-lines">
                    {cfg.cardFieldIds.map((id) => {
                      const v = line(r, id);
                      return v ? <span key={id}><i>{byId.get(id)?.name}</i> {v}</span> : null;
                    })}
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {open && d && cfg.tableId && (
        <RecordModal
          record={open}
          fields={formFields}
          primaryFieldId={cfg.titleFieldId}
          labels={d.labels}
          files={d.files}
          tableId={cfg.tableId}
          addFiles={() => reload()}
          canEdit={editable.size > 0}
          canEditField={(f) => editable.has(f.id)}
          canDelete={false}
          canComment={false}
          activity={false}
          allFields={formFields}
          onSave={(patch) => save(open.id, patch)}
          onDelete={() => undefined}
          onClose={() => setOpenId(null)}
        />
      )}
      {designing && <InterfaceDesigner page={page} tables={tables} onClose={() => setDesigning(false)} />}
    </div>
  );
}

/** The designer: pick the table, what each record shows, and which fields people can see and change. */
function InterfaceDesigner({ page, tables, onClose }: { page: InterfacePage; tables: Table[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(page.name);
  const [published, setPublished] = useState(page.published);
  const [cfg, setCfg] = useState<InterfaceConfig>(page.config);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const detail = useQuery({ queryKey: ["table", cfg.tableId], queryFn: () => api.table(cfg.tableId!), enabled: !!cfg.tableId });
  const fields = detail.data?.fields ?? [];
  const views = detail.data?.views ?? [];
  const patch = (p: Partial<InterfaceConfig>) => setCfg({ ...cfg, ...p });
  const shownIds = cfg.fields.map((f) => f.fieldId);
  const others = fields.filter((f) => !shownIds.includes(f.id));

  const pickTable = (tableId: string) => {
    // A new table starts over: its primary field as the heading.
    setCfg({ ...cfg, tableId, viewId: null, titleFieldId: null, cardFieldIds: [], fields: [] });
  };
  const toggleShow = (f: Field, on: boolean) =>
    patch({ fields: on ? [...cfg.fields, { fieldId: f.id, editable: false }] : cfg.fields.filter((x) => x.fieldId !== f.id), cardFieldIds: on ? cfg.cardFieldIds : cfg.cardFieldIds.filter((x) => x !== f.id), titleFieldId: !on && cfg.titleFieldId === f.id ? null : cfg.titleFieldId });
  const toggleEdit = (id: string, on: boolean) => patch({ fields: cfg.fields.map((x) => (x.fieldId === id ? { ...x, editable: on } : x)) });
  const toggleCard = (id: string, on: boolean) => patch({ cardFieldIds: on ? [...cfg.cardFieldIds, id].slice(0, 8) : cfg.cardFieldIds.filter((x) => x !== id) });
  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= cfg.fields.length) return;
    const next = [...cfg.fields];
    [next[i], next[j]] = [next[j], next[i]];
    patch({ fields: next });
  };

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      // The heading and card fields are always sent to the viewer, so they must be among the chosen fields.
      const title = cfg.titleFieldId ?? detail.data?.table.primaryFieldId ?? null;
      const fieldsList = cfg.fields.some((f) => f.fieldId === title) || !title ? cfg.fields : [{ fieldId: title, editable: false }, ...cfg.fields];
      await api.updateInterface(page.id, { name: name.trim() || page.name, published, config: { ...cfg, titleFieldId: title, fields: fieldsList } });
      await qc.invalidateQueries({ queryKey: ["interfaces", page.baseId] });
      onClose();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal import-modal ifc-designer">
        <div className="modal-head">
          <div className="modal-icon"><LayoutPanelLeft size={18} /></div>
          <div>
            <h3>Edit interface</h3>
            <p className="modal-sub">Choose what people see and change. Anything you don't tick here is never sent to them — safe to publish to clients.</p>
          </div>
        </div>
        <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field"><span>Description (optional)</span><input value={cfg.description} maxLength={500} onChange={(e) => patch({ description: e.target.value })} placeholder="Shown under the title" /></label>
        <div className="ifc-grid2">
          <label className="field"><span>Table</span>
            <select value={cfg.tableId ?? ""} onChange={(e) => pickTable(e.target.value)}>
              <option value="" disabled>Choose a table…</option>
              {tables.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="field"><span>Records</span>
            <select value={cfg.viewId ?? ""} onChange={(e) => patch({ viewId: e.target.value || null })} disabled={!cfg.tableId}>
              <option value="">All records</option>
              {views.map((v) => <option key={v.id} value={v.id}>Only what “{v.name}” shows</option>)}
            </select>
          </label>
          <label className="field"><span>Layout</span>
            <select value={cfg.layout} onChange={(e) => patch({ layout: e.target.value as InterfaceConfig["layout"] })}>
              <option value="list">List</option>
              <option value="cards">Cards</option>
            </select>
          </label>
          <label className="field"><span>Heading of each record</span>
            <select value={cfg.titleFieldId ?? ""} onChange={(e) => patch({ titleFieldId: e.target.value || null })} disabled={!cfg.tableId}>
              <option value="">Primary field</option>
              {fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>
        </div>

        {cfg.tableId && (
          <div className="ifc-fields">
            <div className="ifc-fields-head"><span>Field</span><span title="Shown under the heading">On card</span><span title="People can change it">Editable</span><span /></div>
            {cfg.fields.map((cf, i) => {
              const f = fields.find((x) => x.id === cf.fieldId);
              if (!f) return null;
              const computed = COMPUTED_TYPES.has(f.type);
              return (
                <div key={f.id} className="ifc-field-row on">
                  <label className="row"><input type="checkbox" checked onChange={() => toggleShow(f, false)} /> {f.name}</label>
                  <input type="checkbox" checked={cfg.cardFieldIds.includes(f.id)} onChange={(e) => toggleCard(f.id, e.target.checked)} />
                  <input type="checkbox" checked={cf.editable && !computed} disabled={computed} title={computed ? "Calculated fields can't be edited" : ""} onChange={(e) => toggleEdit(f.id, e.target.checked)} />
                  <span className="ifc-move">
                    <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} title="Move up"><ArrowUp size={13} /></button>
                    <button className="icon-btn" disabled={i === cfg.fields.length - 1} onClick={() => move(i, 1)} title="Move down"><ArrowDown size={13} /></button>
                  </span>
                </div>
              );
            })}
            {others.map((f) => (
              <div key={f.id} className="ifc-field-row">
                <label className="row"><input type="checkbox" checked={false} onChange={() => toggleShow(f, true)} /> <span className="muted">{f.name}</span></label>
                <span /><span /><span />
              </div>
            ))}
          </div>
        )}

        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={cfg.allowCreate} onChange={(e) => patch({ allowCreate: e.target.checked })} /> People can add new records here <span className="muted small">(clients' records are assigned to them)</span></label>
        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={published} onChange={(e) => setPublished(e.target.checked)} /> <b>Published</b> <span className="muted small">— clients invited to this base can open it</span></label>
        {err && <div className="error">{err}</div>}
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !cfg.tableId} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </div>
  );
}
