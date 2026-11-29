import type { AgentRun, Report, TaskEvent } from "@crane/contracts";

/** Decide from saved evidence, including check failures from superseded candidates. */
export function hasPostmortemFriction(
  events: readonly TaskEvent[],
  runs: readonly AgentRun[],
  report: Report | null,
  costThresholdUsd: number,
): boolean {
  if (report?.landedRetry || report?.validation?.some(failedCheck)) return true;
  if (events.some(frictionEvent)) return true;

  let workRuns = 0;
  for (const run of runs) {
    if (run.kind === "resolve_conflicts" || run.kind === "fix_checks" || run.costUsd > costThresholdUsd) return true;
    if (run.kind === "work" && ++workRuns > 1) return true;
  }
  return false;
}

function frictionEvent({ type, data }: TaskEvent): boolean {
  return type === "blocked" || type === "error" || failedCheck(data?.validation)
    || data?.limit === "turns" || data?.limit === "time" || !!data?.landedRetry;
}

function failedCheck(value: unknown): boolean {
  return !!value && typeof value === "object" && "phase" in value && "status" in value
    && (value.phase === "review" || value.phase === "merge")
    && (value.status === "failed" || value.status === "blocked");
}
