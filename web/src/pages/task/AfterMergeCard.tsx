import {
  AFTER_MERGE_RUN_STATUS_LABEL,
  AFTER_MERGE_STEP_STATUS_LABEL,
  type AfterMergeRun,
  type AfterMergeStepResult,
} from "@crane/contracts";
import { useState } from "react";
import { afterMergeRunAction } from "../../lib/after-merge";
import { api } from "../../lib/api";
import { useApp } from "../../lib/app-context";
import { ago } from "../../lib/format";
import { usePoll } from "../../lib/hooks";
import { useSubmit } from "../../lib/use-submit";

const RUN_TONE: Partial<Record<AfterMergeRun["status"], string>> = {
  passed: "chip-ok", failed: "chip-bad", interrupted: "chip-bad",
};

function StepResult({ step }: { step: AfterMergeStepResult }) {
  const [open, setOpen] = useState(false);
  return <li>
    <code className="mono">{step.command}</code>
    <div className="muted">
      {AFTER_MERGE_STEP_STATUS_LABEL[step.status]}
      {step.exitCode !== null && ` · exit ${step.exitCode}`}
      {step.status !== "skipped" && ` · ${step.durationMs} ms`}
    </div>
    {step.logs && <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Log</summary>
      {open && <pre className="mono">{step.logs}</pre>}
    </details>}
  </li>;
}

function RunControls({ run, onChanged }: { run: AfterMergeRun; onChanged: () => Promise<void> }) {
  const { refresh: refreshApp } = useApp();
  const { data, error: permissionError, refresh } = usePoll(() => api.repoAfterMerge(run.repoId), 5000, [run.repoId]);
  const { busy, error, submit } = useSubmit();
  const action = afterMergeRunAction(run.status);
  const change = () => submit(async () => {
    try {
      if (action === "cancel") await api.cancelAfterMergeRun(run.id);
      if (action === "rerun") await api.rerunAfterMerge(run.id);
      refreshApp();
    } finally {
      await Promise.all([onChanged(), refresh()]);
    }
  });

  return <>
    {(error || permissionError) && <p className="error-text" role="alert">{error || permissionError}</p>}
    {data?.canChange && action && <button className="btn btn-quiet btn-sm" disabled={busy} onClick={change}>
      {action === "cancel" ? "Cancel" : "Rerun"}
    </button>}
  </>;
}

export function AfterMergeCard({ taskId }: { taskId: string }) {
  const { data, error, refresh } = usePoll(() => api.taskAfterMergeRuns(taskId), 3500, [taskId]);
  const run = data?.[0];
  if (!run && !error) return null;
  const time = run && (run.finishedAt ?? run.startedAt ?? run.queuedAt);

  return <section className="card card-pad after-merge-run" aria-label="After merge">
    <div className="after-merge-actions">
      <h3 className="card-title">After merge</h3>
      {run && <span className={`chip ${RUN_TONE[run.status] ?? ""}`} role="status">{AFTER_MERGE_RUN_STATUS_LABEL[run.status]}</span>}
    </div>
    {time && <time className="muted" dateTime={time}>{ago(time)}</time>}
    {error && <p className="error-text" role="alert">{error}</p>}
    {run && <>
      {run.error && <p className="error-text">{run.error}</p>}
      {run.steps.length > 0 && <ol className="after-merge-steps">
        {run.steps.map((step, index) => <StepResult key={`${run.id}:${index}`} step={step} />)}
      </ol>}
      <RunControls run={run} onChanged={refresh} />
    </>}
  </section>;
}
