import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { RUNNER_LIMITS, errorMessage, isDriverName, type DriverName, type RunnerHeartbeat, type RunnerHeartbeatReply, type RunnerJob } from "@crane/contracts";
import type { AgentDriver } from "@crane/agent-protocol";
import { ClaudeCodeDriver, CodexDriver, SimulatedDriver } from "@crane/agent-drivers";
import { FactoryClient, FactoryRefused, sleep } from "./client.js";
import { ContainerStopping, JobCancelled, runJob, type JobDeps } from "./job.js";
import { RepoCache } from "./repo-cache.js";

export interface RunnerOptions {
  /** The factory's address. */
  url: string;
  /** The container's token, from `--token-file`, `--token-stdin` or `CRANE_RUNNER_TOKEN`; never an argument. */
  token: string;
  /** Where clones, worktrees and agent state live. */
  home: string;
  /** How many jobs to run at once, 1 to 8. */
  capacity?: number;
  /** The container's Crane version, reported with each heartbeat. */
  version?: string;
  /** The agents this container can run. Defaults to Claude Code, Codex and the simulated agent. */
  drivers?: AgentDriver[];
  fetch?: typeof fetch;
  heartbeatMs?: number;
  /** How often to ask for work between heartbeats. */
  claimMs?: number;
  retryMs?: number;
  eventIntervalMs?: number;
  log?: (message: string) => void;
}

/** How long a driver's availability answer is reused: checking spawns its CLI. */
const AVAILABILITY_MS = 60_000;

interface Running {
  controller: AbortController;
  done: Promise<void>;
}

/**
 * A Crane container: it checks in with the factory, claims jobs routed to it,
 * runs each with the real driver here (so the agents use this machine's own
 * Claude Code and Codex sign-ins, with Crane's guard and Codex's sandbox), and
 * sends the work back. The factory never sends credentials, and the token
 * stays inside the client.
 */
export class Runner {
  private readonly client: FactoryClient;
  private readonly deps: JobDeps;
  private readonly stopping = new AbortController();
  private readonly running = new Map<string, Running>();
  private readonly capacity: number;
  private readonly drivers: AgentDriver[];
  private available: { at: number; names: DriverName[] } | null = null;
  private fatal: Error | null = null;

  constructor(private readonly opts: RunnerOptions) {
    this.capacity = opts.capacity ?? 1;
    if (!Number.isInteger(this.capacity) || this.capacity < 1 || this.capacity > 8) throw new Error("--capacity takes a number from 1 to 8");
    const home = resolve(opts.home);
    mkdirSync(home, { recursive: true });
    this.client = new FactoryClient({ url: opts.url, token: opts.token, fetch: opts.fetch, retryMs: opts.retryMs, stopping: this.stopping.signal });
    this.drivers = opts.drivers ?? [new ClaudeCodeDriver(), new CodexDriver(), new SimulatedDriver()];
    this.deps = {
      client: this.client,
      cache: new RepoCache(home, this.client),
      home,
      drivers: new Map(this.drivers.map((d) => [d.name, d])),
      log: opts.log ?? ((message) => console.log(message)),
      eventIntervalMs: opts.eventIntervalMs,
    };
  }

  /** Ids of the jobs running now. */
  get jobs(): string[] {
    return [...this.running.keys()];
  }

  /** Run until `stop`, then wait for every job's result to be delivered. Rejects when the factory refuses the token. */
  async start(): Promise<void> {
    const heartbeatMs = this.opts.heartbeatMs ?? RUNNER_LIMITS.heartbeatSeconds * 1000;
    const claimMs = this.opts.claimMs ?? 5000;
    let next = 0;
    while (!this.fatal && (!this.stopping.signal.aborted || this.running.size)) {
      if (Date.now() >= next) {
        await this.heartbeat();
        next = Date.now() + heartbeatMs;
      }
      if (!this.stopping.signal.aborted && !this.fatal) await this.claim();
      const wait = Math.max(0, Math.min(claimMs, next - Date.now()));
      await sleep(this.stopping.signal.aborted ? Math.min(wait, 200) : wait, this.stopping.signal.aborted ? undefined : this.stopping.signal);
    }
    if (this.fatal) {
      this.abortAll(new ContainerStopping());
      await Promise.all([...this.running.values()].map((r) => r.done));
      throw this.fatal;
    }
  }

  /** Stop claiming, stop the agents, and let their results go back as transient failures. */
  stop(): void {
    if (this.stopping.signal.aborted) return;
    this.stopping.abort();
    this.abortAll(new ContainerStopping());
  }

  private abortAll(reason: Error): void {
    for (const { controller } of this.running.values()) controller.abort(reason);
  }

  private async driverNames(): Promise<DriverName[]> {
    if (this.available && Date.now() - this.available.at < AVAILABILITY_MS) return this.available.names;
    const checks = await Promise.all(this.drivers.map(async (d) => ((await d.available().catch(() => false)) ? d.name : null)));
    const names = checks.filter((name): name is DriverName => !!name && isDriverName(name));
    this.available = { at: Date.now(), names };
    return names;
  }

  /** Check in, renewing the leases of running jobs; stop any the factory no longer wants run. */
  private async heartbeat(): Promise<void> {
    const body: RunnerHeartbeat = { drivers: await this.driverNames(), capacity: this.capacity, version: this.opts.version ?? "unknown", jobs: this.jobs };
    try {
      const reply = await this.client.json<RunnerHeartbeatReply>("POST", "heartbeat", { json: body, retry: "few" });
      for (const id of reply?.cancel ?? []) this.running.get(id)?.controller.abort(new JobCancelled());
    } catch (err) {
      this.refused(err, "check in");
    }
  }

  /** Claim jobs until the container is full or the factory has none. */
  private async claim(): Promise<void> {
    while (this.running.size < this.capacity && !this.stopping.signal.aborted) {
      let job: RunnerJob | null;
      try {
        job = await this.client.json<RunnerJob | null>("POST", "jobs/claim", { json: {} });
      } catch (err) {
        return this.refused(err, "ask for work");
      }
      if (!job) return;
      this.launch(job);
    }
  }

  private launch(job: RunnerJob): void {
    const controller = new AbortController();
    this.deps.log(`Claimed job ${job.id}: ${job.kind} for task ${job.taskId} with ${job.driver}`);
    const done = runJob(this.deps, job, controller.signal)
      .catch((err) => this.deps.log(`Job ${job.id} ended without a result: ${errorMessage(err)}`))
      .finally(() => {
        this.running.delete(job.id);
        this.deps.log(`Finished job ${job.id}`);
      });
    this.running.set(job.id, { controller, done });
  }

  /** Log a failed request. A refused token can't get better by trying again, so it stops the container. */
  private refused(err: unknown, what: string): void {
    if (err instanceof FactoryRefused && err.status === 401) {
      this.fatal = new Error("The factory refused this container's token. Rotate it with crane runners rotate, then start again");
      return;
    }
    this.deps.log(`Couldn't ${what}: ${errorMessage(err)}`);
  }
}
