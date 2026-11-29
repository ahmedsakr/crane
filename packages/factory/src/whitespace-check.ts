import { execFile } from "node:child_process";
import type { ValidationRun } from "@crane/contracts";
import { git } from "@crane/backend-runtime";
import { ChecksFailed } from "./checks.js";

/**
 * Crane's own whitespace check on a candidate: `git diff --check` over what the
 * candidate adds, run by the factory so agents needn't spend a turn on it. It
 * records like a configured check and gates the same way.
 */

/** Enough to point at the offending lines without filling the report. */
const MAX_LINES = 40;
const MAX_CHARS = 4000;
const TIMEOUT_MS = 2 * 60_000;
/** `git diff --check` exits 2 when it found whitespace errors or conflict markers. */
const PROBLEMS_FOUND = 2;

/** The command recorded for a candidate measured from `base`, runnable as written in its worktree. */
export function whitespaceCommand(base: string): string {
  return `git diff --check ${base}..HEAD`;
}

/** The first lines of `git diff --check` output, with a note of how much was left out. */
export function boundedProblems(output: string, maxLines = MAX_LINES, maxChars = MAX_CHARS): string {
  // Only newlines: the offending line's own trailing whitespace is the evidence.
  const lines = output.replace(/\n+$/, "").split("\n");
  let kept = lines.slice(0, maxLines).join("\n");
  if (kept.length > maxChars) kept = kept.slice(0, maxChars);
  const shownLines = kept ? kept.split("\n").length : 0;
  const omitted = lines.length - shownLines;
  if (omitted <= 0) return kept;
  return `${kept}\n[${omitted} more line${omitted === 1 ? "" : "s"} not shown; run the command to see them all]`;
}

interface DiffCheckExit {
  code: number | null;
  output: string;
  problem: string | null;
}

/** Git's exit code, or null when it never ran or was killed. */
function exitCode(err: { code?: unknown } | null): number | null {
  if (!err) return 0;
  return typeof err.code === "number" ? err.code : null;
}

function diffCheck(cwd: string, base: string): Promise<DiffCheckExit> {
  return new Promise((resolve) => {
    execFile("git", ["diff", "--check", "--no-color", `${base}..HEAD`], { cwd, timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = exitCode(err);
        const problem = code === null ? `Couldn't run it: ${err!.message}` : null;
        resolve({ code, output: `${stdout}${code !== PROBLEMS_FOUND && stderr ? stderr : ""}`, problem });
      });
  });
}

function whitespaceStatus(exit: DiffCheckExit): ValidationRun["status"] {
  if (exit.code === 0) return "passed";
  return exit.code === PROBLEMS_FOUND ? "failed" : "blocked";
}

function whitespaceLogs(exit: DiffCheckExit, status: ValidationRun["status"]): string {
  if (status === "passed") return "Crane's whitespace check: no whitespace errors or conflict markers in what this candidate adds";
  if (status === "failed") return `Crane's whitespace check found whitespace errors or conflict markers in what this candidate adds:\n${boundedProblems(exit.output)}`;
  return `Crane's whitespace check gave no verdict: ${exit.problem ?? `git exited with code ${exit.code}`}\n${boundedProblems(exit.output)}`.replace(/\n+$/, "");
}

export interface WhitespaceCheckOptions {
  signal?: AbortSignal | undefined;
  /** Commands whose results still apply to this candidate, as in `runChecks`. */
  alreadyPassed?: ReadonlySet<string>;
}

/**
 * Check what HEAD in `cwd` adds since it left `against`: measured from their
 * merge base, so commits that landed on the default branch since aren't read
 * as the candidate's. Records one result, unless an unchanged candidate already
 * passed it, and throws when it didn't pass, like `runChecks`. Returns the
 * result it recorded, if any. Null `against` (no default branch) skips it.
 */
export async function checkWhitespace(cwd: string, against: string | null, phase: ValidationRun["phase"],
  record: (run: ValidationRun) => void, { signal, alreadyPassed = new Set() }: WhitespaceCheckOptions = {}): Promise<ValidationRun | null> {
  if (!against) return null;
  signal?.throwIfAborted();
  const base = await git(cwd, "merge-base", against, "HEAD");
  const command = whitespaceCommand(base);
  if (alreadyPassed.has(command)) return null;
  const start = Date.now();
  const commit = await git(cwd, "rev-parse", "HEAD");
  const exit = await diffCheck(cwd, base);
  signal?.throwIfAborted();
  const status = whitespaceStatus(exit);
  const run: ValidationRun = { phase, commit, command, status, exitCode: exit.code, logs: whitespaceLogs(exit, status), durationMs: Date.now() - start };
  record(run);
  if (status !== "passed") throw new ChecksFailed(`Crane's whitespace check did not pass (${status})`, [run]);
  return run;
}

/** Whether a recorded command is Crane's whitespace check. */
export function isWhitespaceCommand(command: string | null): boolean {
  return !!command && /^git diff --check [0-9a-f]{40,64}\.\.HEAD$/.test(command);
}

/** A check result that didn't pass, as the operator reads it: the whitespace check by name, not its commit range. */
export function failedCheckSummary({ command, status }: Pick<ValidationRun, "command" | "status">): string {
  if (!command) return status === "unconfigured" ? "no review checks are configured" : "the checks changed the candidate";
  const label = isWhitespaceCommand(command) ? "Crane's whitespace check" : command;
  return status === "failed" ? `${label} failed` : `${label} gave no verdict`;
}
