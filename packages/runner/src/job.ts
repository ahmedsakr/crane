import { openAsBlob, rmSync } from "node:fs";
import { join } from "node:path";
import { driverLabel, errorMessage, isDriverName, type Repo, type Report, type RunnerJob, type RunnerResult, type RunUsage } from "@crane/contracts";
import { AgentRunError, REPORT_FENCE, addRunUsage, type AgentDriver, type RunContext } from "@crane/agent-protocol";
import { sanitizeDiagnosticText } from "@crane/diagnostics";
import { installDependencies } from "@crane/worktree-deps";
import { FactoryRefused, retryable, type FactoryClient, type RequestBody } from "./client.js";
import { EventStream } from "./events.js";
import { safeSegment, type RepoCache } from "./repo-cache.js";
import { uploadScreenshots } from "./screenshots.js";
import { bundleResult, closeWorkspace, logDirectory, openWorkspace, resultCommit, type Workspace } from "./workspace.js";

/** The factory said to stop this job: the task was cancelled or its lease is gone. Nothing is sent back. */
export class JobCancelled extends Error {
  constructor() {
    super("The factory stopped this job");
  }
}

/** The container is shutting down. The job is returned as a transient failure, so the factory can retry it. */
export class ContainerStopping extends Error {
  constructor() {
    super("The container stopped before the agent finished");
  }
}

export interface JobDeps {
  client: FactoryClient;
  cache: RepoCache;
  /** The runner's home: repos, worktrees and temporary bundles live under it. */
  home: string;
  drivers: ReadonlyMap<string, AgentDriver>;
  log: (message: string) => void;
  /** How often events are sent, at most. */
  eventIntervalMs?: number;
}

/** What the agent run gathered for the result. */
interface Run {
  sessionId: string | null;
  usage: RunUsage | null;
  report?: Report;
  bundle?: string;
}

const ERROR_CHARS = 2000;

/** The local agent for the job, once it says it is signed in here. */
async function localDriver(deps: JobDeps, job: RunnerJob): Promise<AgentDriver> {
  const driver = deps.drivers.get(job.driver);
  const label = isDriverName(job.driver) ? driverLabel(job.driver) : job.driver;
  if (!driver || !(await driver.available().catch(() => false))) {
    throw new AgentRunError(`${label} isn't signed in on this container. Sign in there, or choose another agent`);
  }
  return driver;
}

/** Install the worktree's dependencies like the factory does. Returns why it couldn't, for the agent's brief. */
async function prepareDependencies(cwd: string, job: RunnerJob, signal: AbortSignal, note: (m: string) => void): Promise<string | undefined> {
  if (job.kind === "observe") return undefined;
  const deferred = job.job?.kind === "resolve_conflicts" && job.job.phase !== "validate" && job.job.deferredDependencies?.length;
  if (deferred) return job.dependencyProblem;
  try {
    const done = await installDependencies(cwd, { signal, onProgress: note });
    if (done) note(done);
    return undefined;
  } catch (err) {
    if (signal.aborted) throw err;
    const problem = `Couldn't install dependencies on the container: ${errorMessage(err).split("\n")[0]}`;
    note(problem);
    return problem;
  }
}

/** The driver's context, pointing at the container's own directories. There is no factory CLI here. */
function runContext(job: RunnerJob, ws: Workspace, run: Run, extra: Pick<RunContext, "signal" | "emit" | "logDirectory" | "dependencyProblem" | "craneHome">): RunContext {
  const repo: Repo = { id: job.repo.id, name: job.repo.name, path: ws.repo, defaultBranch: job.repo.defaultBranch, isFactory: false, addedAt: job.task.createdAt };
  return {
    ...extra,
    task: { ...job.task, worktree: ws.cwd },
    repo,
    cwd: ws.cwd,
    job: job.job,
    resumeSession: job.resumeSession,
    commandEvidence: job.commandEvidence,
    priorRefusals: job.priorRefusals,
    checks: job.checks,
    siblingTasks: job.siblingTasks,
    prerequisites: job.prerequisites,
    postmortemPrompt: job.postmortemPrompt,
    sendBack: job.sendBack,
    allowedTools: job.allowedTools,
    commandAccess: job.commandAccess,
    maxTurns: job.maxTurns,
    model: job.model,
    effort: job.effort,
    onUsage: (usage) => {
      run.usage = addRunUsage(run.usage, usage);
    },
  };
}

/** Get the job's commits and worktree, run the agent there, and collect what goes back. */
async function work(deps: JobDeps, job: RunnerJob, signal: AbortSignal, events: EventStream, run: Run): Promise<void> {
  const note = (message: string) => events.emit("note", message);
  const driver = await localDriver(deps, job);
  const repo = await deps.cache.prepare(job, signal);
  const ws = await openWorkspace(deps.cache, repo, job, deps.home, note);
  try {
    const dependencyProblem = await prepareDependencies(ws.cwd, job, signal, note);
    const logs = job.kind === "observe" ? undefined : await logDirectory(ws.cwd);
    const ctx = runContext(job, ws, run, { signal, emit: events.emit, logDirectory: logs, dependencyProblem, craneHome: deps.home });
    ctx.onSession = (sessionId) => {
      run.sessionId = sessionId;
      deps.client.request("POST", `jobs/${job.id}/session`, { json: { sessionId }, retry: "few" })
        .catch((err) => deps.log(`Couldn't record the session of job ${job.id}: ${errorMessage(err)}`));
    };
    const { report } = await driver.run(ctx);
    if (signal.aborted) throw signal.reason;
    run.report = report;
    const commit = await resultCommit(ws, job);
    if (commit) {
      run.bundle = join(deps.home, "tmp", `${safeSegment(job.id, "job id")}-result.bundle`);
      await bundleResult(ws, job, commit, run.bundle);
    }
    if (job.kind !== "observe") await uploadScreenshots(deps.client, job.id, ws.cwd, report.screenshots, note);
  } finally {
    await closeWorkspace(deps.cache, ws, job).catch((err) => deps.log(`Couldn't remove the worktree of job ${job.id}: ${errorMessage(err)}`));
  }
}

/** The agent's final message as the factory parses it. Validation is the factory's own, so it never travels. */
function finalText(report: Report): string {
  const rest = { ...report };
  delete rest.validation;
  return `${report.summary}\n\n\`\`\`${REPORT_FENCE}\n${JSON.stringify(rest, null, 2)}\n\`\`\`\n`;
}

/** How a failed job reads to the factory. */
function failure(err: unknown, run: Run, signal: AbortSignal): RunnerResult {
  const stopping = signal.reason instanceof ContainerStopping && signal.aborted;
  const message = stopping ? signal.reason.message : sanitizeDiagnosticText(errorMessage(err), ERROR_CHARS).text;
  const agent = err instanceof AgentRunError ? err : null;
  return {
    outcome: "failed",
    error: { message, transient: stopping || (agent ? agent.transient : retryable(err)), ...(agent?.opts.limit ? { limit: agent.opts.limit } : {}) },
    sessionId: agent?.sessionId ?? run.sessionId,
    ...(run.usage ? { usage: run.usage } : {}),
  };
}

/** Send the result, and the bundle if there is one. Retries until the factory takes it or says it never will. */
async function deliver(deps: JobDeps, job: RunnerJob, result: RunnerResult, bundle?: string): Promise<void> {
  const clean = deps.client.redact(result);
  let body: RequestBody | undefined;
  if (bundle) {
    const form = new FormData();
    form.set("result", JSON.stringify(clean));
    form.set("bundle", await openAsBlob(bundle), "result.bundle");
    body = form;
  }
  try {
    await deps.client.request("POST", `jobs/${job.id}/result`, body ? { body, retry: "forever" } : { json: clean, retry: "forever" });
  } catch (err) {
    if (!(err instanceof FactoryRefused)) throw err;
    deps.log(`The factory refused the result of job ${job.id}: ${err.message}`);
  }
}

/**
 * Run one claimed job from start to finish. Never throws: whatever happens
 * becomes the job's result, except when the factory itself stopped the job.
 */
export async function runJob(deps: JobDeps, job: RunnerJob, signal: AbortSignal): Promise<void> {
  const events = new EventStream(deps.client, job.id, deps.eventIntervalMs);
  const run: Run = { sessionId: null, usage: null };
  let result: RunnerResult;
  try {
    await work(deps, job, signal, events, run);
    result = { outcome: "succeeded", finalText: finalText(run.report!), sessionId: run.sessionId, ...(run.usage ? { usage: run.usage } : {}) };
  } catch (err) {
    result = failure(err, run, signal);
  }
  await events.close();
  try {
    if (signal.reason instanceof JobCancelled) deps.log(`Stopped job ${job.id}, as the factory asked`);
    else await deliver(deps, job, result, run.bundle);
  } finally {
    if (run.bundle) rmSync(run.bundle, { force: true });
    await deps.cache.forget(job).catch(() => undefined);
  }
}
