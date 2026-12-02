import { validateAfterMergeSteps, type AfterMergeStep } from "@crane/contracts";
import { useRef, useState } from "react";

export function AfterMergeSteps({ steps }: { steps: AfterMergeStep[] }) {
  return <ol className="after-merge-steps">
    {steps.map((step, index) => <li key={index}>
      <code className="mono">{step.command}</code>
      {step.purpose && <div className="muted">{step.purpose}</div>}
    </li>)}
  </ol>;
}

export function useAfterMergeSteps(steps: AfterMergeStep[]) {
  const nextId = useRef(steps.length);
  const [rows, setRows] = useState(() => steps.map((step, id) => ({ ...step, id })));
  const add = () => {
    const id = nextId.current++;
    setRows((previous) => [...previous, { id, command: "", purpose: "" }]);
  };
  const remove = (id: number) => setRows((previous) => previous.filter((row) => row.id !== id));
  const update = (id: number, field: keyof AfterMergeStep, value: string) =>
    setRows((previous) => previous.map((row) => row.id === id ? { ...row, [field]: value } : row));
  const read = () => validateAfterMergeSteps(rows);
  return { rows, add, remove, update, read };
}

export function AfterMergeStepFields({ draft, busy }: { draft: ReturnType<typeof useAfterMergeSteps>; busy: boolean }) {
  return <>
    <ol className="after-merge-steps">
      {draft.rows.map(({ id, command, purpose }, index) => <li key={id} className="after-merge-step-fields">
        <label className="tuning-field">
          <span>Command</span>
          <input className="input mono" value={command} disabled={busy} required maxLength={2000} spellCheck={false}
            onChange={(e) => draft.update(id, "command", e.target.value)} />
        </label>
        <label className="tuning-field">
          <span>Purpose</span>
          <input className="input" value={purpose} disabled={busy} maxLength={500}
            onChange={(e) => draft.update(id, "purpose", e.target.value)} />
        </label>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy || draft.rows.length <= 1}
          aria-label={`Remove step ${index + 1}`} onClick={() => draft.remove(id)}>Remove step</button>
      </li>)}
    </ol>
    <button type="button" className="btn btn-quiet btn-sm" disabled={busy || draft.rows.length >= 20}
      onClick={draft.add}>Add step</button>
  </>;
}
