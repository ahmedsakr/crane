import type { ValidationRun } from "@crane/contracts";
import { git } from "@crane/backend-runtime";
import { runCommand, type CheckExit } from "./command-process.js";

const CHECK_TIMEOUT_MS = 10 * 60_000;

/** 126 and 127 are the shell's "can't execute" and "not found": the command never judged the candidate. */
function checkStatus(exit: CheckExit): ValidationRun["status"] {
  if (exit.noVerdict || exit.code === 126 || exit.code === 127) return "blocked";
  return exit.code === 0 ? "passed" : "failed";
}

export interface RunChecksOptions {
  signal?: AbortSignal | undefined;
  /** The most one check may run. */
  timeoutMs?: number;
  /**
   * Skips commands whose results the caller has verified still apply; merge
   * checks never pass it. The candidate check in `runChecks` always runs.
   */
  alreadyPassed?: ReadonlySet<string>;
}

/** Only operator settings supply commands. Agents cannot configure these gates. */
export async function runChecks(cwd: string, commands: string[], phase: ValidationRun["phase"],
  record: (run: ValidationRun) => void,
  { signal, timeoutMs = CHECK_TIMEOUT_MS, alreadyPassed = new Set() }: RunChecksOptions = {}): Promise<void> {
  const commit = await git(cwd, "rev-parse", "HEAD");
  const results: ValidationRun[] = [];
  for (const command of commands.length ? commands : [null]) {
    signal?.throwIfAborted();
    if (command && alreadyPassed.has(command)) continue;
    const start = Date.now();
    let result: ValidationRun = { phase, commit, command, status: "unconfigured", exitCode: null,
      logs: "No repository checks configured by the operator", durationMs: 0 };
    if (command) {
      const exit = await runCommand(command, cwd, { timeoutMs, signal });
      // Stopped by the operator or the factory. That says nothing about the candidate, so it isn't evidence.
      signal?.throwIfAborted();
      result = { ...result,
        status: checkStatus(exit),
        exitCode: exit.code,
        logs: exit.note ? `${exit.logs}\n${exit.note}` : exit.logs };
    }
    result.durationMs = Date.now() - start;
    results.push(result);
    record(result);
  }
  // A command that edits or commits code has not verified the candidate we will push.
  if (await git(cwd, "rev-parse", "HEAD") !== commit || await git(cwd, "status", "--porcelain", "--untracked-files=no")) {
    const result: ValidationRun = { phase, commit, command: null, status: "blocked", exitCode: null,
      logs: "Checks changed the candidate commit or tracked files", durationMs: 0 };
    record(result);
    results.push(result);
  }
  const failures = results.filter(r => r.status !== "passed");
  if (failures.length) throw new ChecksFailed(`Repository checks did not pass (${failures.map(r => r.status).join(", ")})`, failures);
}

/** Checks ran and gave the candidate something other than a pass: `failures` are their recorded results. */
export class ChecksFailed extends Error {
  constructor(message: string, readonly failures: ValidationRun[]) {
    super(message);
    this.name = "ChecksFailed";
  }
}
