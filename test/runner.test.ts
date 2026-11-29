import "../src/application.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AgentRunError, type AgentDriver, type RunContext } from "@crane/agent-protocol";
import { ClaudeCodeDriver, SimulatedDriver } from "@crane/agent-drivers";
import { createApp } from "@crane/http-server";
import { Runner, type RunnerOptions } from "@crane/runner";
import { RemoteDriver } from "../packages/factory/src/remote/driver.js";
import { runnerToken } from "../src/cli/runner.js";
import { CLAUDE_FRESH_RUN } from "./support/fake-agents.js";
import { temporaryRoot } from "./support/fixtures.js";
import { sh } from "./support/git.js";
import { commitIn, remoteSetup, type RemoteSetup } from "./support/remote-fixture.js";

/**
 * A real `Runner` against an in-process `createApp`: the factory's side is the
 * RemoteDriver a work run uses, the container's side runs real drivers in its
 * own clone. Requests go through `app.request`, so no socket is opened.
 */

type Fetch = typeof fetch;

/** The container's token, issued the way `crane runners rotate` does. */
function issueToken(s: RemoteSetup): string {
  const runner = s.runner();
  const owner = s.store.access.operatorById(runner.operatorId)!;
  return s.actions.rotateRunnerToken({ kind: "operator", id: owner.id, name: owner.name }, runner.id).token;
}

function appFetch(s: RemoteSetup): Fetch {
  const app = createApp(s.store, { clientKey: () => "container" });
  return ((input: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(app.request(input instanceof URL ? input.href : input, init))) as Fetch;
}

function startRunner(t: TestContext, s: RemoteSetup, token: string, opts: Partial<RunnerOptions>) {
  const logs: string[] = [];
  const runner = new Runner({
    url: "http://localhost", token, home: temporaryRoot(t, "crane-runner-home-"), fetch: appFetch(s),
    heartbeatMs: 40, claimMs: 10, retryMs: 2, eventIntervalMs: 10, log: (m) => logs.push(m), ...opts,
  });
  const running = runner.start();
  t.after(async () => {
    runner.stop();
    await running;
  });
  return { runner, running, logs };
}

/** Every event and run the factory recorded for the task, as one string to search. */
const recorded = (s: RemoteSetup) => JSON.stringify([s.store.listEvents(s.taskId), s.store.listRuns(s.taskId), s.store.runners.openJobFor(s.taskId)]);

test("runner: claims a work job, runs the agent locally, streams events and returns commits Crane lands on the branch", async (t) => {
  const s = await remoteSetup(t);
  const token = issueToken(s);
  const before = sh(s.wt, "rev-parse", "HEAD");
  startRunner(t, s, token, { drivers: [new SimulatedDriver(1)] });
  const driver = new RemoteDriver(s.store, s.runner().id, "simulated", { pollMs: 5 });
  const sessions: string[] = [];
  const { report } = await driver.run(s.ctx({ onSession: (id) => sessions.push(id) }));

  assert.ok(report.summary, "the factory parsed the container's report");
  assert.equal(report.validation, undefined);
  assert.deepEqual(sessions, [`sim-${s.taskId}`]);
  // Crane fast-forwarded its own worktree, on the task's branch, to the container's commit.
  const after = sh(s.wt, "rev-parse", "HEAD");
  assert.notEqual(after, before);
  assert.equal(sh(s.wt, "rev-parse", `${after}~1`), before);
  assert.equal(sh(s.wt, "symbolic-ref", "--short", "HEAD"), s.branch);
  assert.match(sh(s.wt, "show", `HEAD:.crane-simulated/${s.taskId}.md`), /Simulated change/);
  // The container's activity reached the task's log, labelled with its job.
  const events = s.store.listEvents(s.taskId);
  const wrote = events.find((e) => e.message === `Wrote .crane-simulated/${s.taskId}.md`);
  assert.ok(wrote, "container events are in the task's activity");
  assert.equal(typeof wrote.data?.runnerJob, "string");
  assert.equal(s.runner().drivers.includes("simulated"), true, "the heartbeat reported the container's agents");
  assert.ok(!recorded(s).includes(token), "the token is in no event, run or job");
});

test("runner: cancelling the task stops the container's agent", async (t) => {
  const s = await remoteSetup(t);
  let started!: () => void;
  const running = new Promise<void>((resolve) => (started = resolve));
  let stopped: unknown = null;
  const hanging: AgentDriver = {
    name: "simulated", label: "Hanging", available: async () => true,
    run: (ctx: RunContext) => new Promise((_, reject) => {
      started();
      ctx.signal.addEventListener("abort", () => {
        stopped = ctx.signal.reason;
        reject(new AgentRunError("stopped"));
      }, { once: true });
    }),
  };
  const { runner } = startRunner(t, s, issueToken(s), { drivers: [hanging] });
  const driver = new RemoteDriver(s.store, s.runner().id, "simulated", { pollMs: 5 });
  const run = driver.run(s.ctx());
  await running;
  assert.equal(runner.jobs.length, 1);
  s.ac.abort();
  await assert.rejects(run, /told to stop/);
  for (let i = 0; i < 200 && (stopped === null || runner.jobs.length); i++) await delay(10);
  assert.ok(stopped instanceof Error && /factory stopped this job/.test(stopped.message), "the agent's signal was aborted by the factory");
  assert.deepEqual(runner.jobs, []);
});

test("runner: network failures are retried, and the finished result still arrives", async (t) => {
  const s = await remoteSetup(t);
  const real = appFetch(s);
  const failed: string[] = [];
  const seen = new Map<string, number>();
  // The first two tries of every kind of request fail as if the factory were unreachable.
  const flaky = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname.replace(/j-[A-Za-z0-9-]+/, ":id");
    const tries = (seen.get(path) ?? 0) + 1;
    seen.set(path, tries);
    if (tries <= 2) {
      failed.push(path);
      throw new TypeError("fetch failed");
    }
    return real(input, init);
  }) as Fetch;
  startRunner(t, s, issueToken(s), { drivers: [new SimulatedDriver(1)], fetch: flaky });
  const driver = new RemoteDriver(s.store, s.runner().id, "simulated", { pollMs: 5 });
  const before = sh(s.wt, "rev-parse", "HEAD");
  await driver.run(s.ctx());
  assert.notEqual(sh(s.wt, "rev-parse", "HEAD"), before, "the commits arrived");
  for (const path of ["/api/runner/heartbeat", "/api/runner/jobs/claim", "/api/runner/jobs/:id/bundle", "/api/runner/jobs/:id/result"]) {
    assert.ok(failed.includes(path), `${path} failed and was retried`);
  }
});

test("runner: a conflict resolution recreates the merge on the container and comes back as a tree in Crane's merge workdir", async (t) => {
  const s = await remoteSetup(t);
  commitIn(s.wt, "README.md", "branch side\n", "branch edit");
  commitIn(s.checkout, "README.md", "main side\n", "main edit");
  const merge = join(temporaryRoot(t, "crane-runner-merge-"), "work");
  // Inside a temporary root, so the fixtures remove it with the checkout.
  sh(s.checkout, "worktree", "add", "-q", "--detach", merge, "main");
  assert.throws(() => sh(merge, "merge", "--no-commit", "--no-ff", s.branch));
  const head = sh(merge, "rev-parse", "HEAD");
  const mergeHead = sh(merge, "rev-parse", "MERGE_HEAD");
  startRunner(t, s, issueToken(s), { drivers: [new SimulatedDriver(1)] });
  const driver = new RemoteDriver(s.store, s.runner().id, "simulated", { pollMs: 5 });
  const { report } = await driver.run(s.ctx({ cwd: merge, job: { kind: "resolve_conflicts", base: "main", files: ["README.md"] } }));
  assert.match(report.summary, /Kept both sides/);
  assert.equal(readFileSync(join(merge, "README.md"), "utf8"), "main side\nbranch side\n");
  // Only the tree came back: HEAD and the merge in progress are as Crane left them.
  assert.equal(sh(merge, "rev-parse", "HEAD"), head);
  assert.equal(sh(merge, "rev-parse", "MERGE_HEAD"), mergeHead);
  assert.equal(sh(merge, "diff", "--name-only", "--diff-filter=U"), "");
});

/** A fake `claude` that records its arguments and environment, edits a file, and finishes. */
function fakeClaude(t: TestContext) {
  const dir = temporaryRoot(t, "crane-runner-claude-");
  const bin = join(dir, "claude");
  const seen = join(dir, "seen.json");
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) { console.log("1.0.0"); process.exit(0); }
// Probes such as --help run in the test's own cwd: only a real -p run edits its worktree.
if (!process.argv.includes("-p")) process.exit(0);
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ argv: process.argv, env: process.env }));
fs.writeFileSync("from-claude.txt", "edited on the container\\n");
for (const m of ${JSON.stringify(CLAUDE_FRESH_RUN)}) console.log(JSON.stringify(m));
`);
  chmodSync(bin, 0o755);
  return { bin, seen: () => readFileSync(seen, "utf8") };
}

test("runner: the token comes only from a file, stdin or the environment, and never reaches the agent", async (t) => {
  const s = await remoteSetup(t);
  const token = issueToken(s);
  const file = join(temporaryRoot(t, "crane-runner-token-"), "token");
  writeFileSync(file, `${token}\n`);
  assert.equal(await runnerToken({ tokenFile: file }, {}), token);
  assert.equal(await runnerToken({ tokenStdin: true }, {}, async () => token), token);
  const env: NodeJS.ProcessEnv = { CRANE_RUNNER_TOKEN: token };
  assert.equal(await runnerToken({}, env), token);
  assert.equal(env.CRANE_RUNNER_TOKEN, undefined, "the variable is removed before any agent starts");
  await assert.rejects(runnerToken({ tokenFile: file }, { CRANE_RUNNER_TOKEN: token }), /one way/);
  await assert.rejects(runnerToken({}, {}), /--token-file/);
  // `crane runner start` has no option that takes the token.
  const { registerRunner } = await import("../src/cli/commands/runner.js");
  const { Command } = await import("commander");
  const program = new Command().exitOverride();
  registerRunner(program);
  const start = program.commands.find((c) => c.name() === "runner")!.commands.find((c) => c.name() === "start")!;
  assert.deepEqual(start.options.map((o) => o.long).sort(), ["--capacity", "--home", "--token-file", "--token-stdin", "--url"]);

  const claude = fakeClaude(t);
  const { runner } = startRunner(t, s, token, { drivers: [new ClaudeCodeDriver(claude.bin)] });
  const driver = new RemoteDriver(s.store, s.runner().id, "claude-code", { pollMs: 5 });
  const { report } = await driver.run(s.ctx());
  assert.equal(report.summary, "All good");
  assert.equal(sh(s.wt, "show", "HEAD:from-claude.txt"), "edited on the container");
  const seen = claude.seen();
  assert.ok(!seen.includes(token), "the agent's argv and environment never hold the token");
  assert.ok(!(JSON.parse(seen).argv as string[]).some((a) => a.includes(s.wt)), "the agent works in the container's directories, not Crane's");
  assert.ok(!recorded(s).includes(token));
  assert.ok(existsSync(join(s.wt, "from-claude.txt")));
  assert.deepEqual(runner.jobs, []);
});
