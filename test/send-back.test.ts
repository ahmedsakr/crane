import "../src/application.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunContext, AgentDriver } from "@crane/agent-protocol";
import type { Task, ValidationRun } from "@crane/contracts";
import { Store } from "@crane/storage";
import { OperatorActions } from "@crane/factory/actions";
import { runAgent } from "../packages/factory/src/agent-runner.js";
import { userPrompt } from "../packages/agent-drivers/src/prompts.js";
import { onFixtureCleanup, temporaryRoot } from "./support/fixtures.js";
import { sh } from "./support/git.js";

/**
 * Send back: a task in review goes back to its agent on the same branch and
 * worktree, briefed on the operator's note and the review checks that failed
 * on the branch's latest commit, instead of starting over or looping a merge fixer.
 */

const BRANCH = "crane/fix-tests-t1";
const CHECK = "npm test";

function review(commit: string, status: ValidationRun["status"], logs = ""): ValidationRun {
  return { phase: "review", commit, command: CHECK, status, exitCode: status === "failed" ? 1 : 0, logs, durationMs: 1 };
}

/** A repo with the task branch in a worktree, and the task waiting for review with a failed `npm test` on its tip. */
function setup(t: TestContext, patch: Partial<Task> = {}) {
  const root = temporaryRoot(t, "crane-send-back-");
  const checkout = join(root, "checkout");
  sh(root, "init", "-q", "-b", "main", checkout);
  writeFileSync(join(checkout, "notes.md"), "first\n");
  sh(checkout, "add", "notes.md");
  sh(checkout, "commit", "-q", "-m", "start");
  const worktree = join(root, "wt");
  sh(checkout, "worktree", "add", "-q", "-b", BRANCH, worktree);
  writeFileSync(join(worktree, "notes.md"), "second\n");
  sh(worktree, "commit", "-q", "-am", "work");
  const tip = sh(worktree, "rev-parse", "HEAD");
  const store = new Store(join(root, "crane.db"));
  onFixtureCleanup(t, () => store.close());
  const repo = store.addRepo({ path: checkout });
  const created = store.createTask({ kind: "maintenance", title: "Fix tests", brief: "Make it work", repoId: repo.id, autonomy: "propose" });
  const report = { summary: "Did it", findings: [], changedFiles: ["notes.md"], validation: [
    review("0".repeat(40), "failed", "older commit"),
    review(tip, "failed", "not ok 3 - parses the header\nexpected 2, got 3"),
  ] };
  const reviewCheckpoint = { commit: tip, tree: "t".repeat(40), checks: [CHECK], dependencies: null, environment: "e" } as Task["reviewCheckpoint"];
  store.updateTask(created.id, { status: "needs_review", branch: BRANCH, worktree, agentId: "a-one", sessionId: "s-old",
    report, reviewCheckpoint, finishedAt: new Date().toISOString(), ...patch });
  return { store, actions: new OperatorActions(store), task: store.getTask(created.id)!, tip, worktree };
}

test("send back: queues the task on its branch with the note and the failed review check on its tip", async (t) => {
  const { store, actions, task, tip } = setup(t);
  const sent = await actions.sendBack(task.id, "  The header test still fails  ");
  assert.equal(sent.status, "queued");
  assert.equal(sent.branch, BRANCH, "keeps the branch");
  assert.ok(sent.worktree, "keeps the worktree");
  assert.equal(sent.reviewCheckpoint, null, "a checkpoint would skip the agent");
  assert.equal(sent.sessionId, null, "a fresh session hears the send-back");
  assert.equal(sent.agentId, null);
  assert.equal(sent.report?.summary, "Did it", "the report and its check history stay");
  const pending = store.pendingSendBack(task.id);
  assert.deepEqual(pending && { ...pending, failures: pending.failures.map((f) => [f.command, f.exitCode, f.logs]) }, {
    note: "The header test still fails",
    commit: tip,
    failures: [[CHECK, 1, "not ok 3 - parses the header\nexpected 2, got 3"]],
  }, "only the failure on the branch tip, not the older commit's");
  const events = store.listEvents(task.id);
  assert.ok(events.some((e) => e.type === "operator" && e.message === "Sent back: The header test still fails"));
  assert.ok(events.some((e) => e.type === "status" && e.message === `Sent back to its agent on ${BRANCH} with ${CHECK}`));
});

test("send back: applies until the task is next ready for review", async (t) => {
  const { store, actions, task } = setup(t);
  await actions.sendBack(task.id);
  assert.equal(store.pendingSendBack(task.id)?.note, "", "the failed check is enough without a note");
  store.transitionStatus(task.id, { from: ["queued"], to: "running" });
  assert.ok(store.pendingSendBack(task.id), "a restart mid-run still has it");
  store.transitionStatus(task.id, { from: ["running"], to: "needs_review" });
  assert.equal(store.pendingSendBack(task.id), null, "a later run isn't told about an earlier send-back");
  const second = await actions.sendBack(task.id, "Again");
  assert.equal(second.status, "queued");
  assert.equal(store.pendingSendBack(task.id)?.note, "Again");
});

test("send back: a check that passed on the tip after failing isn't sent, so a note is needed", async (t) => {
  const { actions, task, tip, store } = setup(t);
  store.updateTask(task.id, { report: { ...task.report!, validation: [...task.report!.validation!, review(tip, "passed")] } });
  await assert.rejects(actions.sendBack(task.id), /No review check failed on the branch's latest commit, so say what the agent should change/);
  assert.equal(store.getTask(task.id)!.status, "needs_review");
  const sent = await actions.sendBack(task.id, "Rename the helper");
  assert.deepEqual(store.pendingSendBack(sent.id)?.failures, []);
});

test("send back: refuses tasks that aren't in review, have no branch, or lost their worktree", async (t) => {
  const running = setup(t, { status: "running" });
  await assert.rejects(running.actions.sendBack(running.task.id, "x"), /isn't waiting for review. It's working/);
  const observe = setup(t, { autonomy: "observe", branch: null, worktree: null });
  await assert.rejects(observe.actions.sendBack(observe.task.id, "x"), /has no branch to send back/);
  const gone = setup(t);
  rmSync(gone.worktree, { recursive: true, force: true });
  await assert.rejects(gone.actions.sendBack(gone.task.id, "x"), /worktree is gone, so its agent can't pick the branch back up. Retry it instead/);
  await assert.rejects(gone.actions.sendBack(gone.task.id, 3 as unknown as string), /Note must be text/);
  assert.equal(gone.store.getTask(gone.task.id)!.status, "needs_review", "a refusal changes nothing");
});

test("send back: the agent's prompt quotes the note and the failure excerpt, and keeps the branch's work", () => {
  const store = new Store(":memory:");
  try {
    const task = store.createTask({ kind: "maintenance", title: "Fix tests", brief: "Make it work", repoId: null, autonomy: "propose" });
    const prompt = userPrompt(task, undefined, { sendBack: {
      note: "Use ``` fences carefully", commit: "c".repeat(40),
      failures: [{ command: CHECK, exitCode: 1, logs: "not ok 3 - parses the header" }],
    } });
    assert.match(prompt, /## Sent back by the operator/);
    assert.match(prompt, /An earlier run of this task already did work here/);
    assert.ok(prompt.includes(`at commit \`${"c".repeat(40)}\``));
    assert.ok(prompt.includes("````text\nUse ``` fences carefully\n````"), "a note can't close its own fence");
    assert.ok(prompt.includes("## `npm test` (exit 1)"));
    assert.ok(prompt.includes("not ok 3 - parses the header"));
    assert.match(prompt, /never delete, skip, or weaken a test/);
    assert.doesNotMatch(userPrompt(task), /Sent back by the operator/, "only a sent-back run hears it");
  } finally { store.close(); }
});

test("send back: work runs carry the pending send-back to the driver; merge jobs don't", async () => {
  const store = new Store(":memory:");
  try {
    const task = store.createTask({ kind: "maintenance", title: "Fix tests", brief: "", repoId: null, autonomy: "propose" });
    store.upsertAgent({ id: "a-one", name: "One", driver: "test" });
    store.addEvent(task.id, "operator", "Sent back: fix it", { sendBack: { note: "fix it", commit: null, failures: [] } });
    const seen: (RunContext["sendBack"])[] = [];
    const driver: AgentDriver = { name: "test", label: "Test", available: async () => true, run: async (ctx) => {
      seen.push(ctx.sendBack);
      return { report: { summary: "Done", findings: [], changedFiles: [] } };
    } };
    const base = { task, repo: null, cwd: "/unused", signal: new AbortController().signal, emit: () => {} };
    await runAgent({ store, maxTurns: 0, retryDelayMs: 1 }, "a-one", driver, base);
    await runAgent({ store, maxTurns: 0, retryDelayMs: 1 }, "a-one", driver,
      { ...base, job: { kind: "fix_checks", base: "main", commit: "abc", failures: [] } });
    assert.deepEqual(seen, [{ note: "fix it", commit: null, failures: [] }, undefined]);
  } finally { store.close(); }
});
