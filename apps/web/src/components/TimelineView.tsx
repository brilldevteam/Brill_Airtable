import { cellToText, isDateLike, type RecordRow } from "@brill/shared";
import { CalendarX2, ChartGantt, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CHOICE_COLORS } from "../colors";
import { dayKey, keyOf, moveToDay } from "./CalendarView";
import type { ViewContext } from "./TableWorkspace";

const DAY_MS = 86400000;
const ROW_H = 36;
const NAME_W = 210;
const ZOOMS = { Days: 36, Weeks: 14, Months: 5 } as const;

const toNum = (key: string) => { const [y, m, d] = key.split("-").map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY_MS); };
const fromNum = (n: number) => { const d = new Date(n * DAY_MS); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`; };

interface Drag { id: string; mode: "move" | "resize"; startX: number; delta: number }

/** Records as bars from a start date to an end date. Drag a bar to move it; drag its right edge to change the end. */
export function TimelineView({ ctx }: { ctx: ViewContext }) {
  const { view, allFields, records, primaryFieldId, saveCells } = ctx;
  const startField = allFields.find((f) => f.id === view.config.dateFieldId && isDateLike(f));
  const endField = allFields.find((f) => f.id === view.config.endDateFieldId && isDateLike(f));
  const colorField = allFields.find((f) => f.id === view.config.colorFieldId && f.type === "singleSelect");
  const primary = allFields.find((f) => f.id === primaryFieldId);
  const canStart = startField?.type === "date" && ctx.canEditField(startField);
  const canEnd = !endField || (endField.type === "date" && ctx.canEditField(endField));
  const editable = !!canStart && canEnd;

  const [zoom, setZoom] = useState<keyof typeof ZOOMS>("Weeks");
  const ppd = ZOOMS[zoom];
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;
  const scroller = useRef<HTMLDivElement>(null);

  const q = ctx.search.trim().toLowerCase();
  const shown = q ? records.filter((r) => allFields.some((f) => cellToText(f, r.cells[f.id] ?? null, ctx.labels).toLowerCase().includes(q))) : records;

  const items = useMemo(() => {
    if (!startField) return { dated: [] as { r: RecordRow; s: number; e: number }[], undated: [] as RecordRow[] };
    const dated: { r: RecordRow; s: number; e: number }[] = [];
    const undated: RecordRow[] = [];
    for (const r of shown) {
      const sk = dayKey(r.cells[startField.id] ?? null);
      if (!sk) { undated.push(r); continue; }
      const ek = endField ? dayKey(r.cells[endField.id] ?? null) : null;
      const s = toNum(sk);
      dated.push({ r, s, e: Math.max(s, ek ? toNum(ek) : s) });
    }
    dated.sort((a, b) => a.s - b.s || a.e - b.e);
    return { dated, undated };
  }, [shown, startField, endField]);

  const todayN = toNum(keyOf(new Date()));
  const first = Math.min(todayN - 7, ...items.dated.map((i) => i.s)) - 3;
  const last = Math.max(todayN + 45, ...items.dated.map((i) => i.e)) + 14;
  const total = last - first + 1;
  const width = total * ppd;

  // Open scrolled to today.
  useEffect(() => {
    scroller.current?.scrollTo({ left: Math.max(0, (todayN - first) * ppd - 200) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, !!startField]);

  // Months across the top, then days (or week starts when zoomed out).
  const months = useMemo(() => {
    const out: { label: string; left: number; w: number }[] = [];
    let n = first;
    while (n <= last) {
      const d = new Date(n * DAY_MS);
      const next = Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / DAY_MS);
      const end = Math.min(next, last + 1);
      out.push({ label: d.toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" }), left: (n - first) * ppd, w: (end - n) * ppd });
      n = end;
    }
    return out;
  }, [first, last, ppd]);
  const ticks = useMemo(() => {
    const out: { n: number; label: string; weekend: boolean }[] = [];
    for (let n = first; n <= last; n++) {
      const dow = new Date(n * DAY_MS).getUTCDay();
      const d = new Date(n * DAY_MS);
      if (zoom === "Days") out.push({ n, label: String(d.getUTCDate()), weekend: dow === 0 || dow === 6 });
      else if (zoom === "Weeks" && dow === 1) out.push({ n, label: String(d.getUTCDate()), weekend: false });
      else if (zoom === "Months" && d.getUTCDate() === 1) out.push({ n, label: "", weekend: false });
    }
    return out;
  }, [first, last, zoom]);

  // Pointer drag (window listeners so the pointer can leave the bar).
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const cur = dragRef.current;
      if (cur) setDrag({ ...cur, delta: Math.round((e.clientX - cur.startX) / ppd) });
    };
    const up = () => {
      const cur = dragRef.current;
      setDrag(null);
      if (!cur || cur.delta === 0 || !startField) return;
      const it = items.dated.find((i) => i.r.id === cur.id);
      if (!it) return;
      const cells: Record<string, string> = {};
      const shiftStart = cur.mode === "move";
      if (shiftStart) cells[startField.id] = moveToDay(it.r.cells[startField.id] ?? null, fromNum(it.s + cur.delta), !!startField.options.includeTime);
      if (endField) {
        const ne = shiftStart ? it.e + cur.delta : Math.max(it.s, it.e + cur.delta);
        cells[endField.id] = moveToDay(it.r.cells[endField.id] ?? null, fromNum(ne), !!endField.options.includeTime);
      }
      if (Object.keys(cells).length) saveCells(cur.id, cells);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!drag, ppd, items, startField, endField]);

  if (!startField) {
    return (
      <div className="center muted kanban-empty">
        <div>
          <ChartGantt size={30} />
          <p>Choose a start date field to lay records out on the timeline, using “Start date” in the toolbar.</p>
        </div>
      </div>
    );
  }
  // Resizing needs an end field; without one a bar is a single day that only moves.
  const canResize = editable && !!endField;

  const toneOf = (r: RecordRow) => {
    const choiceId = colorField ? (r.cells[colorField.id] as string | undefined) : undefined;
    const color = colorField?.options.choices?.find((c) => c.id === choiceId)?.color;
    return color ? CHOICE_COLORS[color] : null;
  };
  const nameOf = (r: RecordRow) => (primary ? cellToText(primary, r.cells[primary.id] ?? null, ctx.labels) : "") || "Unnamed record";

  return (
    <div className="timeline">
      <div className="cal-head">
        <h2>Timeline</h2>
        <div className="cal-nav">
          <button className="btn sm" onClick={() => scroller.current?.scrollTo({ left: Math.max(0, (todayN - first) * ppd - 200), behavior: "smooth" })}>Today</button>
          {(Object.keys(ZOOMS) as (keyof typeof ZOOMS)[]).map((z) => (
            <button key={z} className={"btn sm" + (zoom === z ? " primary" : "")} onClick={() => setZoom(z)}>{z}</button>
          ))}
        </div>
        <div className="spacer" />
        {items.undated.length > 0 && <span className="muted small"><CalendarX2 size={13} /> {items.undated.length} without a start date</span>}
        {!editable && <span className="muted small">Dates come from a formula or are locked, so bars can't be dragged.</span>}
        {editable && ctx.canAddRecords && (
          <button className="btn sm" onClick={async () => {
            const rec = await ctx.addRecord({ [startField.id]: moveToDay(null, keyOf(new Date()), !!startField.options.includeTime) });
            if (rec) ctx.openRecord(rec.id);
          }}><Plus size={14} /> Add</button>
        )}
      </div>

      <div className="tl-scroll" ref={scroller}>
        <div className="tl-inner" style={{ width: width + NAME_W }}>
          <div className="tl-header" style={{ height: 48 }}>
            <div className="tl-corner" style={{ width: NAME_W }} />
            <div className="tl-axis" style={{ width }}>
              {months.map((m) => <div key={m.left} className="tl-month" style={{ left: m.left, width: m.w }}>{m.label}</div>)}
              {ticks.map((t) => <div key={t.n} className={"tl-tick" + (t.weekend ? " weekend" : "")} style={{ left: (t.n - first) * ppd, width: zoom === "Days" ? ppd : undefined }}>{t.label}</div>)}
            </div>
          </div>
          <div className="tl-body">
            {items.dated.length === 0 && <div className="panel-empty" style={{ padding: 20 }}>No records have a start date yet.</div>}
            {items.dated.map(({ r, s, e }) => {
              const active = drag?.id === r.id ? drag : null;
              const ns = active?.mode === "move" ? s + active.delta : s;
              const ne = active ? Math.max(ns, e + active.delta) : e;
              const tone = toneOf(r);
              return (
                <div key={r.id} className="tl-row" style={{ height: ROW_H }}>
                  <button className="tl-name" style={{ width: NAME_W }} onClick={() => ctx.openRecord(r.id)} title={nameOf(r)}>{nameOf(r)}</button>
                  <div className="tl-lane" style={{ width }}>
                    <div
                      className={"tl-bar" + (active ? " dragging" : "") + (editable ? " movable" : "")}
                      style={{
                        left: (ns - first) * ppd, width: Math.max(ppd, (ne - ns + 1) * ppd) - 2,
                        ...(tone ? { background: tone.bg, color: tone.fg, borderColor: tone.fg + "55" } : {}),
                      }}
                      title={`${nameOf(r)}: ${fromNum(ns)}${ne > ns ? " → " + fromNum(ne) : ""}`}
                      onPointerDown={(ev) => { if (editable && ev.button === 0) { ev.preventDefault(); setDrag({ id: r.id, mode: "move", startX: ev.clientX, delta: 0 }); } }}
                      onClick={() => { if (!drag) ctx.openRecord(r.id); }}
                    >
                      <span className="tl-label">{nameOf(r)}</span>
                      {canResize && (
                        <span
                          className="tl-handle"
                          onPointerDown={(ev) => { ev.stopPropagation(); ev.preventDefault(); setDrag({ id: r.id, mode: "resize", startX: ev.clientX, delta: 0 }); }}
                        />
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            <div className="tl-today" style={{ left: NAME_W + (todayN - first) * ppd + ppd / 2, top: 0 }} />
          </div>
        </div>
      </div>
    </div>
  );
}
