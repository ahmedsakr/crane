import {
  AFTER_MERGE_RUN_STATUS_LABEL,
  AFTER_MERGE_STEP_STATUS_LABEL,
  type AfterMergeRun,
  type AfterMergeStepResult,
} from "@crane/contracts";
import { useState } from "react";
import { useLocation } from "react-router-dom";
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

function RunControls({ run, refreshRuns, canChange }: { run: AfterMergeRun; refreshRuns: () => Promise<void>; canChange: boolean }) {
  const { refresh: refreshApp } = useApp();
  const { busy, error, submit } = useSubmit();
  const action = afterMergeRunAction(run.status);
  const change = () => submit(async () => {
    try {
      if (action === "cancel") await api.cancelAfterMergeRun(run.id);
      if (action === "rerun") await api.rerunAfterMerge(run.id);
      refreshApp();
    } finally {
      await refreshRuns();
    }
  });

  return <>
    {error && <p className="error-text" role="alert">{error}</p>}
    {canChange && action && <button className="btn btn-quiet btn-sm" disabled={busy} onClick={change}>
      {action === "cancel" ? "Cancel" : "Rerun"}
    </button>}
  </>;
}

function RunResult({ run, ...controls }: Parameters<typeof RunControls>[0]) {
  const time = run.finishedAt ?? run.startedAt ?? run.queuedAt;
  return <div className="after-merge-run">
    <div className="after-merge-actions">
      <span className={`chip ${RUN_TONE[run.status] ?? ""}`} role="status">{AFTER_MERGE_RUN_STATUS_LABEL[run.status]}</span>
      <time className="muted" dateTime={time}>{ago(time)}</time>
    </div>
    {run.error && <p className="error-text">{run.error}</p>}
    {run.steps.length > 0 && <ol className="after-merge-steps">
      {run.steps.map((step, index) => <StepResult key={index} step={step} />)}
    </ol>}
    <RunControls run={run} {...controls} />
  </div>;
}

function RunHistory({ runs, refreshRuns }: { runs: AfterMergeRun[]; refreshRuns: () => Promise<void> }) {
  const [latest, ...previous] = runs;
  const repoId = latest!.repoId;
  const { data, error } = usePoll(() => api.repoAfterMerge(repoId), 5000, [repoId]);
  const selected = useLocation().state?.afterMergeRunId;
  const controls = { refreshRuns, canChange: data?.canChange ?? false };
  return <>
    {error && <p className="error-text" role="alert">{error}</p>}
    <RunResult key={latest!.id} run={latest!} {...controls} />
    {previous.length > 0 && <details open={previous.some((run) => run.id === selected) || undefined}>
      <summary>Previous runs ({previous.length})</summary>
      <div className="after-merge-run">
        {previous.map((run) => <details key={run.id} open={run.id === selected || undefined}>
          <summary>{AFTER_MERGE_RUN_STATUS_LABEL[run.status]} · {run.id}</summary>
          <RunResult run={run} {...controls} />
        </details>)}
      </div>
    </details>}
  </>;
}

export function AfterMergeCard({ taskId }: { taskId: string }) {
  const { data, error, refresh } = usePoll(() => api.taskAfterMergeRuns(taskId), 3500, [taskId]);
  if (!data?.length && !error) return null;
  return <section className="card card-pad after-merge-run" aria-label="After merge">
    <h3 className="card-title">After merge</h3>
    {error && <p className="error-text" role="alert">{error}</p>}
    {!!data?.length && <RunHistory runs={data} refreshRuns={refresh} />}
  </section>;
}
