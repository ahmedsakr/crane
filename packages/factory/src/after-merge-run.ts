import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterMergeDir, git } from "@crane/backend-runtime";
import { errorMessage, type AfterMergeStepResult, type Repo } from "@crane/contracts";
import { sanitizeDiagnosticText } from "@crane/diagnostics";
import type { ClaimedAfterMergeRun, Store } from "@crane/storage";
import { installDependencies } from "@crane/worktree-deps";
import { runCommand } from "./command-process.js";
import { removeScratchWorktree } from "./git.js";

/**
 * After-merge steps: the commands a repo's after-merge editors saved, run
 * after every successful merge into it.
 *
 *   1. `runMerge` queues a run with the steps saved at that moment
 *      (`queueAfterMerge`), so a later edit doesn't change it.
 *   2. The runner claims queued runs, at most one per repo, and checks the
 *      merged commit out, detached, in `$CRANE_HOME/after-merge/<runId>`.
 *      Never the operator's checkout.
 *   3. It runs the steps in order, stopping at the first failure; the rest are
 *      recorded as skipped. Logs are redacted before they're stored.
 *   4. The scratch worktree is removed whatever happened. A run cut short by
 *      the factory stopping is interrupted, and nothing reruns it on its own.
 *
 * Results never change the merged task's status; they show as notes on it.
 */

/** The most one step may run. */
export const AFTER_MERGE_STEP_TIMEOUT_MS = 30 * 60_000;
/** Characters of one step's output to keep before redaction. The store caps the run as a whole. */
const STEP_LOG_CHARS = 256 * 1024;

const redact = (text: string, limit = STEP_LOG_CHARS * 2) => sanitizeDiagnosticText(text, limit).text;

/**
 * Queue a run of `repoId`'s saved steps for the merge of `taskId` at `commit`,
 * when its steps are turned on and there are some. Returns whether it queued one.
 */
export function queueAfterMerge(store: Store, repoId: string, taskId: string, commit: string): boolean {
  const { enabled, steps } = store.afterMerge.config(repoId);
  if (!enabled || !steps.length) return false;
  store.afterMerge.enqueue(repoId, taskId, commit, steps);
  return true;
}

export interface AfterMergeRunnerOptions {
  store: Store;
  log: (line: string) => void;
  /** Tell the operator on a task's feed. */
  note: (taskId: string, message: string) => void;
  /** Where scratch worktrees go. Default `afterMergeDir()`. */
  dir?: () => string;
  stepTimeoutMs?: number;
}

/** Runs queued after-merge steps in the background, one run per repo at a time. */
export class AfterMergeRunner {
  private ac = new AbortController();
  private active = new Set<Promise<void>>();
  /** Runs wait until start() has cleared what an earlier factory left behind. */
  private ready = false;

  constructor(private opts: AfterMergeRunnerOptions) {}

  private get dir() { return (this.opts.dir ?? afterMergeDir)(); }

  /** Close runs an earlier factory left running, remove their scratch worktrees, then run what's queued. */
  async start(): Promise<void> {
    const { store, note } = this.opts;
    for (const run of store.afterMerge.interruptRunning()) {
      note(run.taskId, "After-merge steps were interrupted by a restart. An after-merge editor can rerun them");
    }
    await this.pruneScratch();
    this.ready = true;
    this.poke();
  }

  /** Start every queued run whose repo has none running. */
  poke(): void {
    if (!this.ready || this.ac.signal.aborted) return;
    for (;;) {
      let run: ClaimedAfterMergeRun | null;
      try {
        run = this.opts.store.afterMerge.claimNext();
      } catch (err) {
        this.opts.log(`Couldn't pick up after-merge steps: ${errorMessage(err)}`);
        return;
      }
      if (!run) return;
      this.track(this.execute(run));
    }
  }

  /** Stop running steps. Resolves once runs in progress have recorded where they got to and cleaned up. */
  async stop(): Promise<void> {
    this.ac.abort();
    await Promise.allSettled([...this.active]);
  }

  /** Wait for every queued run to finish. */
  async idle(): Promise<void> {
    while (this.active.size) await Promise.allSettled([...this.active]);
  }

  private track(work: Promise<void>) {
    // Nothing awaits this until stop(), and an unhandled rejection would end the factory with every agent in it.
    const tracked: Promise<void> = work
      .catch((err) => this.opts.log(`Couldn't finish after-merge steps: ${errorMessage(err)}`))
      .finally(() => {
        this.active.delete(tracked);
        this.poke();
      });
    this.active.add(tracked);
  }

  private async pruneScratch() {
    await rm(this.dir, { recursive: true, force: true }).catch(() => {});
    for (const repo of this.opts.store.listRepos()) await git(repo.path, "worktree", "prune").catch(() => {});
  }

  private async execute(run: ClaimedAfterMergeRun) {
    const { store } = this.opts;
    const signal = this.ac.signal;
    const repo = store.getRepo(run.repoId);
    if (!repo) return this.end(run, "failed", "Its repo is no longer connected");
    const work = join(this.dir, run.id);
    this.opts.log(`Running after-merge steps for ${run.taskId}`);
    try {
      const failed = await this.runInScratch(run, repo, work);
      signal.throwIfAborted();
      this.end(run, failed === null ? "passed" : "failed", failed);
    } catch (err) {
      if (signal.aborted) this.end(run, "interrupted", null);
      else this.end(run, "failed", null, `Couldn't prepare the merged commit: ${redact(errorMessage(err), 2000)}`);
    }
  }

  private async runInScratch(run: ClaimedAfterMergeRun, repo: Repo, work: string) {
    const signal = this.ac.signal;
    try {
      await git(repo.path, "worktree", "add", "--detach", "--quiet", work, run.commit);
      signal.throwIfAborted();
      await installDependencies(work, { from: repo.path, signal });
      signal.throwIfAborted();
      return await this.runSteps(run, work);
    } finally {
      await removeScratchWorktree(repo, work);
    }
  }

  /** Run the steps in order. Returns the redacted command that failed, or null when all passed. */
  private async runSteps(run: ClaimedAfterMergeRun, work: string): Promise<string | null> {
    const signal = this.ac.signal;
    let failed: string | null = null;
    for (const step of run.plannedSteps) {
      const command = redact(step.command);
      if (failed !== null) {
        this.record(run, { command, status: "skipped", exitCode: null, logs: "", durationMs: 0 });
        continue;
      }
      const started = Date.now();
      const exit = await runCommand(step.command, work, {
        timeoutMs: this.opts.stepTimeoutMs ?? AFTER_MERGE_STEP_TIMEOUT_MS,
        signal,
        maxLogChars: STEP_LOG_CHARS,
        kind: "after-merge step",
      });
      // Cut short by the factory stopping: that says nothing about the step.
      signal.throwIfAborted();
      const passed = exit.code === 0 && !exit.noVerdict;
      this.record(run, {
        command,
        status: passed ? "passed" : "failed",
        exitCode: exit.code,
        logs: redact(exit.note ? `${exit.logs}\n${exit.note}` : exit.logs),
        durationMs: Date.now() - started,
      });
      if (!passed) failed = command;
    }
    return failed;
  }

  private record(run: ClaimedAfterMergeRun, result: AfterMergeStepResult) {
    this.opts.store.afterMerge.recordStep(run.id, result);
  }

  /** Finish the run and tell the merged task. `failedStep` names the step that failed; `error` a failure before any step. */
  private end(run: ClaimedAfterMergeRun, status: "passed" | "failed" | "interrupted", failedStep: string | null, error?: string) {
    const { store, note, log } = this.opts;
    let message: string;
    if (status === "interrupted") {
      store.afterMerge.interrupt(run.id, "The factory stopped while the steps ran");
      message = "After-merge steps were interrupted because the factory stopped. An after-merge editor can rerun them";
    } else if (status === "passed") {
      store.afterMerge.finish(run.id, "passed", null);
      message = "After-merge steps passed";
    } else {
      const reason = error ?? `Step failed: ${failedStep}`;
      store.afterMerge.finish(run.id, "failed", reason);
      message = error ? `After-merge steps failed: ${error}` : `After-merge step failed: ${failedStep}`;
    }
    log(`${message} (${run.taskId})`);
    note(run.taskId, message);
  }
}
