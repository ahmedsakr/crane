import type { ValidationRun } from "./report.js";

/** One failed check as an agent is shown it: the part of its output worth reading. */
export interface SendBackCheck {
  command: string;
  exitCode: number | null;
  logs: string;
}

/**
 * What the operator sent a task back to its agent with: their note, and the
 * review checks that failed on the branch commit they sent back. The agent picks
 * the same branch back up and is briefed on this until the task is next ready
 * for review.
 */
export interface SendBack {
  note: string;
  /** The branch commit sent back, or null when Crane couldn't read it. */
  commit: string | null;
  failures: SendBackCheck[];
}

/**
 * The review checks whose latest result on `commit` is a failure, newest run
 * per command. A command that failed and then passed on the same commit isn't
 * listed.
 */
export function failedReviewChecks(runs: readonly ValidationRun[], commit: string): ValidationRun[] {
  const latest = new Map<string, ValidationRun>();
  for (const run of runs) {
    if (run.phase === "review" && run.commit === commit && run.command) latest.set(run.command, run);
  }
  return [...latest.values()].filter((run) => run.status === "failed");
}
