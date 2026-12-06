import type { User } from "@brill/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AtSign, Code2, KeyRound, MonitorSmartphone, Trash2, UserRound } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api";
import { initials } from "./AppBar";
import { EmailOffNote, useEmailSending } from "../pages/AccountPages";

/** Account settings: name, password, and signing out of other devices. */
export function AccountDialog({ user, onClose }: { user: User; onClose: () => void }) {
  const qc = useQueryClient();
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: api.sessions });
  const [name, setName] = useState(user.name);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string; part: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  const run = async (part: string, fn: () => Promise<string>) => {
    setBusy(part);
    setMsg(null);
    try {
      setMsg({ kind: "ok", text: await fn(), part });
    } catch (e) {
      setMsg({ kind: "err", text: (e as Error).message, part });
    } finally {
      setBusy(null);
    }
  };
  const note = (part: string) =>
    msg?.part === part ? <div className={msg.kind === "ok" ? "acct-ok" : "error"}>{msg.text}</div> : null;

  const saveName = (e: FormEvent) => {
    e.preventDefault();
    run("name", async () => {
      await api.updateMe(name.trim());
      await qc.invalidateQueries({ queryKey: ["me"] });
      return "Name saved.";
    });
  };
  const emailSending = useEmailSending();
  const [newEmail, setNewEmail] = useState("");
  const [emailPassword, setEmailPassword] = useState("");
  const saveEmail = (e: FormEvent) => {
    e.preventDefault();
    run("email", async () => {
      const r = await api.changeEmail(newEmail.trim(), emailPassword);
      setNewEmail("");
      setEmailPassword("");
      return `Almost done — we sent a link to ${r.pending}. Open it to switch your account to that email.`;
    });
  };
  const savePassword = (e: FormEvent) => {
    e.preventDefault();
    run("password", async () => {
      await api.changePassword(current, next);
      setCurrent("");
      setNext("");
      await qc.invalidateQueries({ queryKey: ["sessions"] });
      return "Password changed. Your other devices have been signed out.";
    });
  };

  const others = Math.max(0, (sessions.data?.active ?? 1) - 1);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal acct-modal" role="dialog" aria-modal="true" aria-labelledby="acct-title">
        <div className="modal-head">
          <span className="avatar acct-avatar">{initials(user.name)}</span>
          <div>
            <h3 id="acct-title">Account settings</h3>
            <p className="modal-sub">{user.email}</p>
          </div>
        </div>

        <form className="acct-section" onSubmit={saveName}>
          <div className="acct-title"><UserRound size={15} /> Profile</div>
          <label className="field-label" htmlFor="acct-name">Full name</label>
          <div className="acct-row">
            <input id="acct-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
            <button className="btn" disabled={busy === "name" || !name.trim() || name.trim() === user.name}>Save</button>
          </div>
          {note("name")}
        </form>

        <form className="acct-section" onSubmit={saveEmail}>
          <div className="acct-title"><AtSign size={15} /> Email</div>
          <p className="modal-sub" style={{ margin: 0 }}>
            Now: <b>{user.email}</b>{user.emailVerified === false && " (not confirmed yet)"}. The change happens once you open the link we send to the new address.
          </p>
          <label className="field-label" htmlFor="acct-email">New email</label>
          <input id="acct-email" type="email" autoComplete="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="you@company.com" />
          <label className="field-label" htmlFor="acct-email-pass">Current password</label>
          <input id="acct-email-pass" type="password" autoComplete="current-password" value={emailPassword} onChange={(e) => setEmailPassword(e.target.value)} />
          <div><button className="btn" disabled={busy === "email" || !newEmail.trim() || !emailPassword}>{busy === "email" ? "Sending…" : "Send confirmation link"}</button></div>
          {note("email")}
          {!emailSending && msg?.part === "email" && msg.kind === "ok" && <EmailOffNote />}
        </form>

        <form className="acct-section" onSubmit={savePassword}>
          <div className="acct-title"><KeyRound size={15} /> Password</div>
          <label className="field-label" htmlFor="acct-cur">Current password</label>
          <input id="acct-cur" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          <label className="field-label" htmlFor="acct-new">New password</label>
          <input id="acct-new" type="password" autoComplete="new-password" minLength={10} placeholder="At least 10 characters" value={next} onChange={(e) => setNext(e.target.value)} />
          <div><button className="btn" disabled={busy === "password" || !current || next.length < 10}>Change password</button></div>
          {note("password")}
        </form>

        <div className="acct-section">
          <div className="acct-title"><MonitorSmartphone size={15} /> Devices</div>
          <p className="modal-sub" style={{ margin: 0 }}>
            {sessions.isLoading ? "…" : others === 0 ? "You're only signed in here." : `You're also signed in on ${others} other ${others === 1 ? "device or browser" : "devices or browsers"}.`}
          </p>
          <div>
            <button
              className="btn"
              disabled={busy === "devices" || others === 0}
              onClick={() => run("devices", async () => {
                await api.revokeOtherSessions();
                await qc.invalidateQueries({ queryKey: ["sessions"] });
                return "Signed out of all other devices.";
              })}
            >
              Sign out of other devices
            </button>
          </div>
          {note("devices")}
        </div>

        <ApiTokens />

        <div className="modal-actions">
          <button className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

/** Personal API tokens: shown once when made, usable as "Authorization: Bearer …". */
function ApiTokens() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["apiTokens"], queryFn: api.apiTokens });
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const make = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const r = await api.createApiToken(name.trim());
      setFresh(r.token);
      setName("");
      await qc.invalidateQueries({ queryKey: ["apiTokens"] });
    } catch (x) { setErr((x as Error).message); }
  };
  return (
    <form className="acct-section" onSubmit={make}>
      <div className="acct-title"><Code2 size={15} /> API tokens</div>
      <p className="modal-sub" style={{ margin: 0 }}>
        Connect Zapier, Make, n8n or your own scripts. A token can do what you can do. Send it as <code>Authorization: Bearer &lt;token&gt;</code>. See docs/API.md.
      </p>
      {fresh && (
        <div className="acct-ok">
          Copy your token now — it won't be shown again.
          <div className="row" style={{ gap: 8, marginTop: 6 }}>
            <input readOnly value={fresh} onFocus={(e) => e.currentTarget.select()} style={{ flex: 1, fontFamily: "monospace" }} />
            <button type="button" className="btn" onClick={async () => { await navigator.clipboard.writeText(fresh).catch(() => undefined); setCopied(true); setTimeout(() => setCopied(false), 1800); }}>{copied ? "Copied" : "Copy"}</button>
          </div>
        </div>
      )}
      {(q.data?.tokens ?? []).map((t) => (
        <div key={t.id} className="row" style={{ gap: 8, alignItems: "center" }}>
          <span style={{ flex: 1 }}><b>{t.name}</b> <span className="muted small">{t.prefix}… · {t.lastUsedAt ? `used ${new Date(t.lastUsedAt).toLocaleDateString()}` : "never used"}</span></span>
          <button type="button" className="btn sm danger" title="Revoke" onClick={async () => { await api.deleteApiToken(t.id); await qc.invalidateQueries({ queryKey: ["apiTokens"] }); }}><Trash2 size={14} /></button>
        </div>
      ))}
      <div className="row" style={{ gap: 8 }}>
        <input placeholder="Token name, e.g. Zapier" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} style={{ flex: 1 }} />
        <button className="btn" disabled={!name.trim()}>Create token</button>
      </div>
      {err && <div className="error">{err}</div>}
    </form>
  );
}
