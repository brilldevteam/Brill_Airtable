import { useRef, useState } from "react";
import { useCollaborators } from "./PeoplePicker";

/**
 * A textarea where typing "@" suggests the people who can open this base. The name is stored as plain
 * "@Name" text; the server notifies the people it finds that way when the cell is saved.
 */
export function MentionTextarea({ value, onChange, onBlur, rows = 4 }: {
  value: string; onChange: (v: string) => void; onBlur?: () => void; rows?: number;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const people = useCollaborators().data?.users ?? [];
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [hi, setHi] = useState(0);
  const q = mention?.query.toLowerCase() ?? "";
  const matches = mention ? people.filter((p) => p.name.toLowerCase().includes(q) || (p.email && p.email.toLowerCase().startsWith(q))).slice(0, 6) : [];

  const onType = (v: string, caret: number) => {
    onChange(v);
    const m = /(^|\s)@([^\s@]{0,30})$/.exec(v.slice(0, caret));
    setMention(m ? { start: caret - m[2].length - 1, query: m[2] } : null);
    setHi(0);
  };
  const choose = (name: string) => {
    if (!mention) return;
    const caret = box.current?.selectionStart ?? value.length;
    onChange(value.slice(0, mention.start) + "@" + name + " " + value.slice(caret));
    const pos = mention.start + name.length + 2;
    setMention(null);
    setTimeout(() => { box.current?.focus(); box.current?.setSelectionRange(pos, pos); }, 0);
  };

  return (
    <div className="mention-wrap" style={{ position: "relative" }}>
      <textarea
        ref={box}
        rows={rows}
        value={value}
        placeholder="Type @ to mention someone"
        onChange={(e) => onType(e.target.value, e.target.selectionStart)}
        onBlur={() => setTimeout(() => { setMention(null); onBlur?.(); }, 120)}
        onKeyDown={(e) => {
          if (!mention || !matches.length) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setHi((hi + 1) % matches.length); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHi((hi - 1 + matches.length) % matches.length); }
          else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); choose(matches[hi].name); }
          else if (e.key === "Escape") { e.stopPropagation(); setMention(null); }
        }}
      />
      {mention && matches.length > 0 && (
        <div className="menu mention-menu" style={{ position: "absolute", left: 0, right: 0, top: "100%", zIndex: 20 }}>
          {matches.map((p, i) => (
            <button key={p.id} className={i === hi ? "checked" : ""} onMouseDown={(e) => { e.preventDefault(); choose(p.name); }}>
              <b>{p.name}</b> {p.email && <small className="muted">{p.email}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
