import { acceptanceCheckRun, lastMergeOutcome, type Report, type Task } from "@crane/contracts";
import type { Store } from "@crane/storage";
import { isAncestor } from "./merge-git.js";

/** Use only factory-recorded delivery commits. A merge's no-op HEAD can be unrelated to the task. */
export async function landedRetryReport(store: Store, task: Task, cwd: string, base: string): Promise<Report | null> {
  const source = task.retryOf ? store.getTask(task.retryOf) : null;
  if (!source || source.repoId !== task.repoId) return null;

  const events = store.listEvents(source.id);
  const merge = source.status === "merged" ? lastMergeOutcome(events) : null;
  const candidate = source.report?.hasContribution === true
    ? source.visualReview?.branchCommit ?? source.visualReview?.commit
    : null;
  const commits = [...new Set([candidate, merge?.commit].filter(fullCommit))];
  if (!commits.length) return null;
  for (const commit of commits) {
    if (!await isAncestor(cwd, commit, base)) return null;
  }

  const approval = events.filter(e => e.type === "operator" && (e.message === "Approved" || e.message.startsWith("Approved: "))).at(-1);
  const priorChecks = source.acceptanceChecks.flatMap(command => {
    const check = acceptanceCheckRun(source, command);
    return check ? [{ command, commit: check.commit, status: check.status }] : [];
  });
  const evidence = `Base ${base} contains delivery commits ${commits.join(", ")} from ${source.id}.`;
  return {
    summary: `Verification only. ${evidence} Review the prior acceptance evidence on ${source.id} and confirm the work still meets this task's criteria. Approve and merge to run the configured merge checks.`,
    completion: { status: "already_satisfied", reason: "The recorded delivery is already in the selected base. Acceptance requires operator review.", evidence },
    landedRetry: {
      sourceTaskId: source.id, base, commits, priorChecks,
      priorAcceptance: source.report?.acceptance ?? [],
      ...(approval ? { priorApproval: { eventId: approval.id, message: approval.message } } : {}),
    },
    hasContribution: false,
    changedFiles: [],
    findings: [],
    visualReview: { required: false, reason: "The verification retry made no changes." },
  };
}

function fullCommit(value: unknown): value is string {
  return typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}
