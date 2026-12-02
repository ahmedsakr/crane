import { AFTER_MERGE_CHANGE_ACTION_LABEL, actorLabel, type AfterMergeView, type OperatorSummary } from "@crane/contracts";
import { useEffect, useState } from "react";
import { availableAfterMergeEditors, type AfterMergeMutation } from "../../lib/after-merge";
import { api } from "../../lib/api";
import { ago } from "../../lib/format";

function GrantEditor({ view, busy, change }: EditorProps) {
  const [operators, setOperators] = useState<OperatorSummary[] | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  useEffect(() => {
    let live = true;
    api.operators().then(
      (result) => { if (live) setOperators(result); },
      (err: Error) => { if (live) setError(err.message); },
    );
    return () => { live = false; };
  }, []);
  const available = availableAfterMergeEditors(operators ?? [], view.editors);
  const choice = available.some(({ username }) => username === selected) ? selected : "";
  if (error) return <p className="error-text" role="alert">{error}</p>;
  if (!operators) return <p className="muted" role="status">Loading operators…</p>;
  if (!available.length) return <p className="muted">No other operators to grant access to.</p>;
  return <form className="sheet-fields" onSubmit={(e) => {
    e.preventDefault();
    if (choice) void change(() => api.grantAfterMergeEditor(view.config.repoId, choice));
  }}>
    <label className="tuning-field">
      <span>Operator to grant access to</span>
      <select className="input" value={choice} disabled={busy} onChange={(e) => setSelected(e.target.value)}>
        <option value="">Choose an operator</option>
        {available.map(({ id, name, username }) => <option key={id} value={username}>{name} (@{username})</option>)}
      </select>
    </label>
    <div><button className="btn btn-quiet btn-sm" disabled={busy || !choice}>Grant access</button></div>
  </form>;
}

interface EditorProps {
  view: AfterMergeView;
  busy: boolean;
  change: AfterMergeMutation;
}

export function AfterMergeEditors({ view, busy, change }: EditorProps) {
  const [open, setOpen] = useState(false);
  return <details className="access-details" onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary>Who can change these</summary>
    <p>Admins and the host can always change these steps.</p>
    {view.editors.length ? <ul className="after-merge-editors">
      {view.editors.map(({ operatorId, name, username }) => <li key={operatorId}>
        <span>{name} <span className="muted">@{username}</span></span>
        {view.canManageEditors && <button className="btn btn-ghost btn-sm" disabled={busy}
          aria-label={`Revoke access for ${username}`}
          onClick={() => change(() => api.revokeAfterMergeEditor(view.config.repoId, username))}>Revoke</button>}
      </li>)}
    </ul> : <p className="muted">No operators have been granted access to this repo.</p>}
    {open && view.canManageEditors && <GrantEditor {...{ view, busy, change }} />}
    <h3>Recent changes</h3>
    {view.recentChanges.length ? <ul className="after-merge-changes">
      {view.recentChanges.map(({ id, action, by, at, detail }) => <li key={id}>
        {AFTER_MERGE_CHANGE_ACTION_LABEL[action]} by {by ? actorLabel(by) : "Unknown"}, <time dateTime={at}>{ago(at)}</time>
        <div className="muted">{detail}</div>
      </li>)}
    </ul> : <p className="muted">No changes yet.</p>}
  </details>;
}
