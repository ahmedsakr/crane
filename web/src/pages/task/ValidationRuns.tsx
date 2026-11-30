import { checkLogPreview, type Task, type ValidationRun } from "@crane/contracts";
import { useMemo, useState } from "react";

/** The checks Crane ran on the candidate, with their logs a tap away. */
export function ValidationRuns({ task }: { task: Task }) {
  return <>
    {task.report?.validation?.map((run, i) => <CheckRun key={`${task.id}:${i}`} run={run} />)}
  </>;
}

function CheckRun({ run }: { run: ValidationRun }) {
  const [logOpen, setLogOpen] = useState(false);
  const preview = useMemo(() => run.status === "passed" ? "" : checkLogPreview(run.logs), [run.status, run.logs]);
  const phase = run.phase === "review" ? "Review" : "Merge";
  return (
    <details className="card card-pad validation-run">
      <summary>{phase} check {run.status} · {run.command ?? "Configuration"}</summary>
      {preview && <pre>{preview}</pre>}
      <p className="mono">{run.commit} · exit {run.exitCode ?? "—"} · {run.durationMs} ms</p>
      {run.logs && <details className="validation-full-log" onToggle={(event) => setLogOpen(event.currentTarget.open)}>
        <summary>Full log</summary>
        {logOpen && <pre>{run.logs}</pre>}
      </details>}
    </details>
  );
}
