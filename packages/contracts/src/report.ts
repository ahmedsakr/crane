/** Agent reports, acceptance and candidate review evidence. */
import type { Task } from "./task.js";

export interface Finding {
  title: string;
  detail: string;
  /** How much this matters, from the agent's point of view. */
  impact: "low" | "medium" | "high";
  /** Rough size of the work to act on it. */
  effort: "small" | "medium" | "large";
}

export interface Report {
  /** Untrusted research output; validated again before it becomes a goal's draft plan. */
  goalPlan?: unknown;
  /** Untrusted research output; validated before it becomes an after-merge proposal plan. */
  afterMergePlan?: unknown;
  /** Missing or non-completed outcomes require operator review for implementation work. */
  completion?: { status: "completed" | "blocked" | "incomplete" | "already_satisfied"; reason: string; evidence: string };
  /** Factory-owned Git evidence, never read from agent output. */
  hasContribution?: boolean;
  /** Factory-owned evidence that a retry's selected base contains a prior delivery. */
  landedRetry?: {
    sourceTaskId: string;
    base: string;
    commits: string[];
    priorAcceptance: AcceptanceResult[];
    priorChecks: Pick<ValidationRun, "command" | "commit" | "status">[];
    priorApproval?: { eventId: number; message: string };
  };
  /** Agent classification and capture steps. Operator decisions live on Task.visualReview. Missing means unknown. */
  visualReview?: { required: boolean; reason: string; captureInstructions?: string };
  /** Factory-owned evidence; never accepted from agent output. Full reports are available on task detail. */
  validation?: ValidationRun[];
  summary: string;
  findings: Finding[];
  /** Files the agent changed, when it was allowed to change any. */
  changedFiles: string[];
  /** Agent paths are relative to the worktree; Crane replaces them with retained attachment names. */
  screenshots?: Screenshot[];
  /** The agent's account of each of the task's acceptance criteria. See `unmetAcceptance`. */
  acceptance?: AcceptanceResult[];
}

/** A dedicated completion hold, independent of advisory findings and acceptance lists. */
export function completionReviewReason(task: Pick<Task, "autonomy" | "report">): string | null {
  if (task.autonomy === "observe") return null;
  const completion = task.report?.completion;
  if (!completion) return "The report has no valid completion outcome.";
  if (completion.status !== "completed") return `${completion.status}: ${completion.reason}${completion.evidence ? ` Evidence: ${completion.evidence}` : ""}`;
  if (task.report?.hasContribution !== true) return "Git shows no new contribution, or contribution evidence is unavailable. Review whether the task is already satisfied.";
  return null;
}

/** One acceptance criterion, as the agent reported it. */
export interface AcceptanceResult {
  /** The criterion's text, as the task gave it. */
  criterion: string;
  met: boolean;
  /** What the agent observed: a command and its output, a file, a test. */
  evidence: string;
}

export interface Screenshot {
  path: string;
  caption: string;
}

export interface ValidationRun {
  phase: "review" | "merge";
  commit: string;
  command: string | null;
  status: "passed" | "failed" | "blocked" | "unconfigured";
  exitCode: number | null;
  logs: string;
  durationMs: number;
}

/** node:test summary counts from the TAP (`# pass 106`) or spec (`ℹ pass 106`) reporter. */
const CHECK_SUMMARY_LINE = /^\s*(?:#|ℹ)\s*(?:tests|suites|pass|fail|cancelled|skipped|todo)\s+\d+\s*$/;
const FAILED_LOG_TAIL = 3000;

/** Summarize passing logs and keep the tail of failed or blocked logs for display. */
export function trimValidationRun(run: ValidationRun): ValidationRun {
  if (run.status === "passed") {
    return { ...run, logs: run.logs.split("\n").filter((line) => CHECK_SUMMARY_LINE.test(line)).join("\n") };
  }
  if (run.logs.length <= FAILED_LOG_TAIL) return run;
  return { ...run, logs: `[${run.logs.length - FAILED_LOG_TAIL} earlier characters omitted]\n${run.logs.slice(-FAILED_LOG_TAIL)}` };
}

/**
 * Where a task's review stands once its report is final, so a restart resumes
 * validation rather than the agent. Written only by the factory, never from agent output.
 */
export interface ReviewCheckpoint {
  commit: string;
  tree: string;
  /** The check list these results answer. */
  checks: string[];
  /** Null when the installed dependencies couldn't be verified, which never matches. */
  dependencies: string | null;
  /** A hash, so it can't expose what's in the factory's environment. */
  environment: string;
  /** Commands that passed with exactly these inputs. Their results are in `report.validation`. */
  passed: string[];
}

export interface VisualReview {
  status: "pending" | "not_required" | "inspected" | "waived";
  commit: string;
  tree: string;
  /** The task branch this candidate came from, when `commit` is a merge of it rather than its tip. */
  branchCommit?: string;
  note: string;
  decidedAt: string | null;
}

export function visualReviewPending(task: Pick<Task, "branch" | "visualReview" | "preApprovedAt">): boolean {
  return !!task.branch && !task.preApprovedAt && (!task.visualReview || task.visualReview.status === "pending");
}

export function visualReviewWaivedByPreApproval(task: Pick<Task, "visualReview" | "preApprovedAt">): boolean {
  return !!task.preApprovedAt && (!task.visualReview || task.visualReview.status === "pending");
}

const normalCriterion = (c: string) => c.trim().replace(/\s+/g, " ").toLowerCase();

/** What the report says about one acceptance criterion, matched by its text. */
export function acceptanceFor(report: Pick<Report, "acceptance"> | null, criterion: string): AcceptanceResult | undefined {
  const want = normalCriterion(criterion);
  const said = (report?.acceptance ?? []).filter((r) => normalCriterion(r.criterion) === want);
  // Reported twice: an unmet entry wins, so a contradiction never reads as met.
  return said.find((r) => !r.met) ?? said[0];
}

/**
 * Crane's latest review result for `command` on the task's candidate, if any.
 * `visualReview` is the factory's record of the candidate its report was
 * finalized with; `branchCommit` keeps that identity once a merge candidate
 * replaces `commit`. Results for earlier candidates stay on the report, and a
 * rerun on the same candidate supersedes what it ran before.
 */
export function acceptanceCheckRun(task: Pick<Task, "report" | "visualReview">, command: string): ValidationRun | undefined {
  const candidate = task.visualReview?.branchCommit ?? task.visualReview?.commit;
  if (!candidate) return undefined;
  return task.report?.validation?.filter((r) => r.phase === "review" && r.commit === candidate && r.command === command).at(-1);
}

/**
 * What the task still has to show before it counts as accepted: criteria its
 * agent reported unmet or not at all, and required checks with no passing
 * result from Crane on the candidate. Empty when it requires neither.
 */
export function unmetAcceptance(task: Pick<Task, "acceptance" | "acceptanceChecks" | "report" | "visualReview">): string[] {
  return [
    ...task.acceptance.filter((c) => acceptanceFor(task.report, c)?.met !== true),
    ...task.acceptanceChecks.filter((command) => acceptanceCheckRun(task, command)?.status !== "passed"),
  ];
}
