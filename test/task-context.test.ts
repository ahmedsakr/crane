import "../src/application.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sh } from "./support/git.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TaskStatus } from "@crane/contracts";
import { AgentRunError, type AgentDriver, type RunContext, type SiblingTask } from "@crane/agent-protocol";
import { Store } from "@crane/storage";
import { Factory } from "@crane/factory/runtime";
import { runAgent } from "../packages/factory/src/agent-runner.js";
import { siblingTasksFor } from "../packages/factory/src/task-context.js";
import { resumePrompt, userPrompt } from "../packages/agent-drivers/src/prompts.js";

process.env.CRANE_HOME = mkdtempSync(join(tmpdir(), "crane-context-home-"));

function setup() {
  const root = mkdtempSync(join(tmpdir(), "crane-context-"));
  sh(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "README.md"), "hello\n");
  sh(root, "add", "README.md");
  sh(root, "commit", "-q", "-m", "initial");
  sh(root, "branch", "crane/empty");
  const commit = sh(root, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "shared setup");
  sh(root, "update-ref", "refs/heads/crane/setup", commit);
  const store = new Store(join(root, "crane.db"));
  const repo = store.addRepo({ path: root, defaultBranch: "main" });
  const base = { kind: "maintenance" as const, brief: "", repoId: repo.id, autonomy: "observe" as const };
  const current = store.createTask({ ...base, title: "Use the shared setup" });
  return { root, store, repo, base, current };
}

test("task context: includes only same-repo pending or unmerged siblings, reading shared refs", async (t) => {
  const { root, store, repo, base, current } = setup();
  t.after(() => store.close());
  const cases: { status: TaskStatus; branch: string | null; hasCommits: boolean | null }[] = [
    { status: "queued", branch: null, hasCommits: false },
    { status: "running", branch: "crane/empty", hasCommits: false },
    { status: "needs_review", branch: "crane/setup", hasCommits: true },
    { status: "approved", branch: "crane/setup", hasCommits: true },
    { status: "merging", branch: "crane/setup", hasCommits: true },
    { status: "done", branch: "crane/setup", hasCommits: true },
    { status: "running", branch: "crane/missing", hasCommits: null },
  ];
  const expected = cases.map(({ status, branch, hasCommits }) => {
    const task = store.createTask({ ...base, autonomy: "propose", title: `${status} setup` });
    // There are no sibling worktrees to inspect: all evidence must come from refs.
    store.updateTask(task.id, { status, branch, worktree: "/unavailable/sibling-worktree" });
    return { id: task.id, title: task.title, status, branch, hasCommits };
  });
  for (const status of ["merged", "rejected", "failed", "cancelled", "done"] as const) {
    const task = store.createTask({ ...base, autonomy: "propose", title: `Exclude ${status}` });
    store.updateTask(task.id, { status, branch: status === "done" ? null : "crane/setup" });
  }
  const other = store.addRepo({ path: join(root, "other") });
  store.createTask({ ...base, repoId: other.id, title: "Other repo" });
  const snapshot = await siblingTasksFor(store, current, repo);
  const byId = (a: SiblingTask, b: SiblingTask) => a.id.localeCompare(b.id);
  assert.deepEqual(snapshot.sort(byId), expected.sort(byId));
  assert.doesNotMatch(JSON.stringify(snapshot), /worktree/);

  sh(root, "update-ref", "refs/heads/main", "refs/heads/crane/setup");
  const afterMerge = await siblingTasksFor(store, current, repo);
  assert.ok(afterMerge.filter((s) => s.branch === "crane/setup").every((s) => s.hasCommits === false));

  const unknown = await siblingTasksFor(store, current, { ...repo, defaultBranch: "missing" });
  assert.ok(unknown.filter((s) => s.branch).every((s) => s.hasCommits === null));
  assert.equal(unknown.find((s) => !s.branch)?.hasCommits, false);
});

test("task context: filters inactive observations and branchless terminal tasks before the cap", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const repo = store.addRepo({ path: join(tmpdir(), "crane-context-no-checkout"), defaultBranch: "main" });
  const base = { kind: "maintenance" as const, brief: "", repoId: repo.id };
  const add = (autonomy: "observe" | "propose", status: TaskStatus, branch: string | null = null) => {
    const task = store.createTask({ ...base, title: `${autonomy} ${status}`, autonomy });
    store.updateTask(task.id, { status, branch });
    return task;
  };
  const current = add("observe", "running");
  const expected = [
    add("observe", "queued"), add("observe", "running"),
    add("propose", "queued"), add("propose", "running"), add("propose", "needs_review"),
    add("propose", "approved", "crane/approved"), add("propose", "done", "crane/done"),
  ];
  add("propose", "approved");
  add("propose", "done");
  add("observe", "needs_review", "crane/observation");
  add("observe", "merging");
  add("observe", "done");
  // Newer finished observations must not crowd older pending tasks out.
  for (let i = 0; i < 205; i++) add("observe", "approved");

  const snapshot = await siblingTasksFor(store, current, repo);
  assert.deepEqual(snapshot.map(({ id }) => id), expected.map(({ id }) => id).reverse());

  const backlog = Array.from({ length: 201 }, () => add("propose", "queued").id);
  const capped = await siblingTasksFor(store, current, repo);
  assert.deepEqual(capped.map(({ id }) => id), backlog.slice(1).reverse());
});

test("task context: post-mortem runs omit sibling context from the user prompt", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const repo = store.addRepo({ path: tmpdir(), defaultBranch: "main" });
  const base = { kind: "maintenance" as const, brief: "", repoId: repo.id };
  const source = store.createTask({ ...base, title: "Landed setup", autonomy: "propose" });
  store.updateTask(source.id, { status: "merged" });
  const task = store.createTask({ ...base, title: "Post-mortem", autonomy: "observe", postmortemOf: source.id });
  store.createTask({ ...base, title: "Pending implementation", autonomy: "propose" });
  const driver: AgentDriver = {
    name: "test", label: "Test", available: async () => true,
    run: async (ctx) => {
      assert.equal(ctx.siblingTasks, undefined);
      const prompt = userPrompt(ctx.task, ctx.job, ctx);
      assert.match(prompt, /Landed setup/);
      assert.doesNotMatch(prompt, /Other recent tasks in this repository|Pending implementation/);
      return { report: { summary: "Done", findings: [], changedFiles: [] } };
    },
  };
  await runAgent({ store, maxTurns: 0, retryDelayMs: 1 }, "context-agent", driver, {
    task, repo, cwd: repo.path, signal: new AbortController().signal, emit: () => {},
  });
});

test("task context: fresh and resumed prompts expose prerequisite state and preserve the brief", (t) => {
  const { store, current } = setup();
  t.after(() => store.close());
  const siblings: SiblingTask[] = [
    { id: "t-setup", title: "Shared build\nsetup", status: "running", branch: "crane/setup", hasCommits: false },
    { id: "t-review", title: "Contracts", status: "needs_review", branch: "crane/contracts", hasCommits: true },
    { id: "t-unknown", title: "Unknown", status: "queued", branch: null, hasCommits: null },
  ];
  for (const prompt of [userPrompt(current, undefined, { siblingTasks: siblings }), resumePrompt({ siblingTasks: siblings })]) {
    const rows = prompt.split("\n").filter((line) => line.startsWith('{"id":')).map((line) => JSON.parse(line));
    assert.deepEqual(rows.map((row) => row.commitsNotOnDefaultBranch), ["no", "yes", "unknown"]);
    assert.equal(rows[0].title, siblings[0]!.title, "multiline titles stay inside their data row");
    assert.equal(rows[0].branch, "crane/setup");
    assert.equal(rows[0].status, "running");
    assert.match(prompt, /snapshot at the start of this run, not a live view/);
    assert.match(prompt, /Do not enter or inspect other tasks' worktrees/);
    assert.match(prompt, /report the unmet prerequisite and unfinished scope explicitly/);
    assert.match(prompt, /do not silently reduce the requested scope/);
  }
  assert.ok(userPrompt(current, undefined, { siblingTasks: siblings }).startsWith(`# ${current.title}\n\n${current.brief}`));
  assert.equal(userPrompt(current), `# ${current.title}\n\n${current.brief}`);
  assert.doesNotMatch(resumePrompt(), /Other recent tasks in this repository/);
  assert.match(resumePrompt({ siblingTasks: [] }), /No other pending or unmerged tasks were found/, "clear a resumed session's old snapshot");
});

test("task context: factory supplies snapshots for fresh and resumed work runs", async (t) => {
  const { store, repo, base, current } = setup();
  const sibling = store.createTask({ ...base, title: "Shared build setup", autonomy: "propose" });
  store.updateTask(sibling.id, { status: "needs_review", branch: "crane/empty" });
  const resumed = store.createTask({ ...base, title: "Resumed work" });
  store.updateTask(resumed.id, { sessionId: "earlier-session" });
  const seen: RunContext[] = [];
  const driver: AgentDriver = {
    name: "test", label: "Test", available: async () => true,
    run: async (ctx) => {
      seen.push(ctx);
      assert.equal(ctx.repo?.id, repo.id);
      assert.deepEqual(ctx.siblingTasks?.find((s) => s.id === sibling.id), {
        id: sibling.id, title: sibling.title, status: "needs_review", branch: "crane/empty", hasCommits: false,
      });
      assert.ok(!ctx.siblingTasks?.some((s) => s.id === ctx.task.id));
      return { report: { summary: "Done", findings: [], changedFiles: [] } };
    },
  };
  const factory = new Factory(store, driver, { crewSize: 1, tickMs: 10 });
  t.after(async () => { await factory.stop(); store.close(); });
  factory.start();
  for (let i = 0; i < 500 && store.getTask(resumed.id)?.status !== "done"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(store.getTask(current.id)?.status, "done");
  assert.equal(store.getTask(resumed.id)?.status, "done");
  assert.equal(seen.length, 2);
  assert.equal(seen.find((ctx) => ctx.task.id === resumed.id)?.resumeSession, "earlier-session");
});

test("task context: an agent hears why its worktree's dependencies couldn't be prepared", async (t) => {
  const { root, store, base } = setup();
  // A lockfile Crane must install from, beside a manifest no install can read.
  writeFileSync(join(root, "package.json"), "{not a manifest");
  writeFileSync(join(root, "package-lock.json"), JSON.stringify({ name: "x", version: "1.0.0", lockfileVersion: 3, packages: {} }));
  sh(root, "add", "package.json", "package-lock.json");
  sh(root, "commit", "-q", "-m", "broken manifest");
  const task = store.createTask({ ...base, autonomy: "propose", title: "Work without dependencies" });
  let problem: string | undefined;
  const driver: AgentDriver = {
    name: "test", label: "Test", available: async () => true,
    run: async (ctx) => {
      problem = ctx.dependencyProblem;
      return { report: { summary: "Done", findings: [], changedFiles: [] } };
    },
  };
  const factory = new Factory(store, driver, { crewSize: 1, tickMs: 10 });
  t.after(async () => { await factory.stop(); store.close(); });
  factory.start();
  for (let i = 0; i < 1000 && ["queued", "running"].includes(store.getTask(task.id)!.status); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.match(problem ?? "", /^Couldn't install dependencies after /);
  assert.match(userPrompt(store.getTask(task.id)!, undefined, { dependencyProblem: problem }), /## Dependencies are not ready\n\nCrane couldn't prepare this worktree's dependencies before starting you: Couldn't install/);
  assert.match(resumePrompt({ dependencyProblem: problem }), /Dependencies are not ready/);
  assert.doesNotMatch(resumePrompt(), /Dependencies are not ready/);
});

test("task context: transient retries refresh sibling state before resuming", async (t) => {
  const { root, store, base, current } = setup();
  const sibling = store.createTask({ ...base, title: "Shared setup", autonomy: "propose" });
  store.updateTask(sibling.id, { status: "needs_review", branch: "crane/empty" });
  let calls = 0;
  const driver: AgentDriver = {
    name: "test", label: "Test", available: async () => true,
    run: async (ctx) => {
      calls++;
      const state = ctx.siblingTasks?.find((s) => s.id === sibling.id);
      if (calls === 1) {
        assert.equal(state?.hasCommits, false);
        sh(root, "update-ref", "refs/heads/crane/empty", "refs/heads/crane/setup");
        throw new AgentRunError("API Error: 503", { transient: true, sessionId: "retry-session" });
      }
      assert.equal(ctx.resumeSession, "retry-session");
      assert.equal(state?.hasCommits, true);
      return { report: { summary: "Done", findings: [], changedFiles: [] } };
    },
  };
  const factory = new Factory(store, driver, { crewSize: 1, tickMs: 10, retryDelayMs: 1 });
  t.after(async () => { await factory.stop(); store.close(); });
  factory.start();
  for (let i = 0; i < 500 && store.getTask(current.id)?.status !== "done"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(store.getTask(current.id)?.status, "done");
  assert.equal(calls, 2);
});
