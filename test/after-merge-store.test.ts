import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AfterMergePlan, AfterMergeProposal, AfterMergeStepResult, EventActor, Overview, Report } from "@crane/contracts";
import { Store } from "@crane/storage";

const AT = "2026-11-21T12:00:00.000Z";
const HOST: EventActor = { kind: "host", name: "Host" };
const PLAN: AfterMergePlan = { summary: "Build the site", steps: [{ command: "npm run build", purpose: "Build" }],
  requirements: ["Node.js"], risks: ["Build can fail"] };
const REPORT: Report = { summary: "Research complete", findings: [], changedFiles: [], afterMergePlan: PLAN,
  completion: { status: "completed", reason: "Found build command", evidence: "package.json" } };
const FACTORY: Overview["factory"] = {
  running: false, paused: false, driver: "simulated", factoryOutdated: false, uiOutdated: false, uiBuild: null, uiCommit: null,
};

function open(t: TestContext, file = ":memory:") {
  const store = new Store(file);
  t.after(() => store.close());
  return store;
}

function tempDb(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "crane-after-merge-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "crane.db");
}

function research(store: Store, repoId: string | null = null) {
  return store.createTask({ kind: "maintenance", title: "Find build commands", brief: "", repoId, autonomy: "observe" });
}

function propose(store: Store, repoId: string) {
  const task = research(store, repoId);
  return store.afterMerge.create({ repoId, prompt: "Build the site", researchTaskId: task.id, createdBy: HOST });
}

test("keeps repo config and audit snapshots readable after disconnect", (t) => {
  const store = open(t);
  const repo = store.addRepo({ path: "/site" });
  const task = research(store);
  const { afterMerge } = store;
  const defaultConfig = { repoId: repo.id, enabled: false, steps: [], prompt: null, savedAt: null, savedBy: null };
  assert.deepEqual(afterMerge.config(repo.id), defaultConfig);
  const config = { ...defaultConfig, enabled: true, steps: PLAN.steps, savedAt: AT, savedBy: HOST };
  afterMerge.setConfig(repo.id, config);
  afterMerge.recordChange(repo.id, HOST, "saved", "Saved build step", AT);
  afterMerge.recordChange(repo.id, HOST, "enabled", "Enabled steps", AT);
  const proposal = afterMerge.create({ repoId: repo.id, prompt: "Build the site", researchTaskId: task.id, createdBy: HOST });
  const run = afterMerge.enqueue(repo.id, task.id, "abc", PLAN.steps);
  store.removeRepo(repo.id);
  assert.equal(store.getRepo(repo.id), null);
  assert.ok(store.getTask(task.id));
  assert.deepEqual(afterMerge.config(repo.id), config);
  assert.deepEqual(afterMerge.latestForRepo(repo.id), proposal);
  assert.deepEqual(afterMerge.listForTask(task.id), [run]);
  assert.deepEqual(afterMerge.listForRepo(repo.id, 1), [run]);
  const [change] = afterMerge.changes(repo.id, 1);
  assert.deepEqual(change, { id: "2", repoId: repo.id, at: AT, by: HOST, action: "enabled", detail: "Enabled steps" });
});

test("operator removal cascades editor grants across repos and preserves historical attribution", (t) => {
  const store = open(t);
  const site = store.addRepo({ path: "/site" });
  const app = store.addRepo({ path: "/app" });
  const operator = (username: string) =>
    store.access.createOperator({ username, name: username, role: "operator", passwordHash: "hash", at: AT });
  const robin = operator("robin");
  const sam = operator("sam");
  const actor: EventActor = { kind: "operator", id: robin.id, name: robin.name };
  const { afterMerge } = store;
  assert.equal(afterMerge.grant(site.id, robin.id, HOST, AT), true);
  assert.equal(afterMerge.grant(site.id, robin.id, actor, AT), false);
  assert.equal(afterMerge.grant(app.id, robin.id, HOST, AT), true);
  assert.equal(afterMerge.grant(site.id, sam.id, HOST, AT), true);
  assert.equal(afterMerge.revoke(site.id, sam.id), true);
  assert.equal(afterMerge.revoke(site.id, sam.id), false);
  assert.equal(afterMerge.grant(app.id, sam.id, actor, AT), true);
  afterMerge.recordChange(app.id, actor, "granted", "Granted Sam", AT);
  store.access.setName(robin.id, "Robin");
  assert.deepEqual(afterMerge.editors(site.id), [
    { operatorId: robin.id, username: "robin", name: "Robin", grantedAt: AT, grantedBy: HOST },
  ]);
  assert.ok(afterMerge.isEditor(app.id, robin.id));
  assert.equal(store.access.deleteOperator(robin.id), true);
  assert.ok(!afterMerge.isEditor(site.id, robin.id) && !afterMerge.isEditor(app.id, robin.id));
  assert.deepEqual(afterMerge.editors(site.id), []);
  assert.deepEqual(afterMerge.editors(app.id).map((editor) => editor.operatorId), [sam.id]);
  assert.deepEqual(afterMerge.changes(app.id, 1)[0]?.by, actor);
});

test("reads reconcile validated plans for done, needs_review, and approved research", (t) => {
  const store = open(t);
  const repo = store.addRepo({ path: "/site" });
  const { afterMerge } = store;
  for (const status of ["done", "needs_review", "approved"] as const) {
    const proposal = propose(store, repo.id);
    assert.deepEqual(afterMerge.get(proposal.id), proposal);
    store.updateTask(proposal.researchTaskId, { status: "running" });
    assert.deepEqual(afterMerge.latestForRepo(repo.id), proposal);
    store.updateTask(proposal.researchTaskId, { status, report: { ...REPORT, afterMergePlan: { ...PLAN, summary: " Build the site " } } });
    const ready = afterMerge.latestForRepo(repo.id)!;
    assert.equal(ready.status, "needs_review");
    assert.equal(ready.revision, proposal.revision + 1);
    assert.deepEqual(ready.plan, PLAN);
    assert.equal(ready.error, null);
    assert.deepEqual(afterMerge.get(proposal.id), ready);
  }
});

test("failed, incomplete, or invalid research blocks the proposal and requires the current revision for decisions", (t) => {
  const store = open(t);
  const repo = store.addRepo({ path: "/site" });
  const { afterMerge } = store;
  for (const [status, report, error] of [
    ["failed", REPORT, /Research failed/],
    ["done", { ...REPORT, completion: undefined }, /did not report completed planning/],
    ["done", { ...REPORT, afterMergePlan: { ...PLAN, steps: [] } }, /1 to 20 steps/],
  ] as const) {
    const proposal = propose(store, repo.id);
    store.updateTask(proposal.researchTaskId, { status, report });
    const blocked = afterMerge.get(proposal.id)!;
    assert.equal(blocked.status, "blocked");
    assert.match(blocked.error ?? "", error);
    assert.equal(blocked.plan, null);
    assert.throws(() => afterMerge.markSaved(blocked.id, blocked.revision), /valid plan/);
    const task = research(store, repo.id);
    const feedback: AfterMergeProposal["feedback"][number] = { text: "Try again", at: AT, by: HOST };
    assert.throws(() => afterMerge.addFeedback(blocked.id, proposal.revision, feedback, task.id), /changed/);
    const pending = afterMerge.addFeedback(blocked.id, blocked.revision, feedback, task.id);
    assert.equal(pending.status, "researching");
    assert.deepEqual(pending.feedback, [feedback]);
    assert.equal(pending.researchTaskId, task.id);
    assert.throws(() => afterMerge.setPlan(pending.id, pending.revision, PLAN), /Wait for research/);
    store.updateTask(task.id, { status: "done", report: REPORT });
    const ready = afterMerge.get(pending.id)!;
    const edited = afterMerge.setPlan(ready.id, ready.revision, { ...PLAN, summary: "Edited" });
    assert.throws(() => afterMerge.markDiscarded(edited.id, ready.revision), /changed/);
    const saved = afterMerge.markSaved(edited.id, edited.revision);
    assert.equal(saved.status, "saved");
    assert.throws(() => afterMerge.markDiscarded(saved.id, saved.revision), /ended/);
  }
  const proposal = propose(store, repo.id);
  const discarded = afterMerge.markDiscarded(proposal.id, proposal.revision);
  store.updateTask(proposal.researchTaskId, { status: "done", report: REPORT });
  assert.deepEqual(afterMerge.get(proposal.id), discarded);
  assert.equal(discarded.status, "discarded");
});

test("queue supersedes only older queued runs in the same repo and claims eligible runs across connections", (t) => {
  const file = tempDb(t);
  const { afterMerge: first } = open(t, file);
  const { afterMerge: second } = open(t, file);
  const enqueue = (repo: string, commit: string) => first.enqueue(repo, "task", commit, PLAN.steps);
  const old = enqueue("site", "a");
  const active = enqueue("site", "b");
  assert.equal(second.getRun(old.id)?.status, "superseded");
  assert.ok(second.getRun(old.id)?.finishedAt);
  assert.deepEqual(second.claimNext(), { ...active, status: "running", startedAt: second.getRun(active.id)?.startedAt,
    plannedSteps: PLAN.steps });
  const waiting = enqueue("site", "c");
  const other = enqueue("app", "d");
  assert.equal(first.claimNext()?.id, other.id, "skip the older run from the busy repo");
  assert.equal(second.claimNext(), null);
  assert.equal(second.cancel(active.id), false);
  assert.equal(second.getRun(waiting.id)?.status, "queued");
  const interrupted = first.interruptRunning();
  assert.deepEqual(new Set(interrupted.map((run) => run.id)), new Set([active.id, other.id]));
  assert.ok(interrupted.every((run) => run.status === "interrupted" && run.finishedAt));
  assert.equal(second.getRun(active.id)?.status, "interrupted");
  assert.deepEqual(second.interruptRunning(), []);
  assert.equal(second.getRun(waiting.id)?.status, "queued");
  assert.equal(second.finish(active.id, "passed", null), false);
  assert.equal(first.cancel(waiting.id), true);
  assert.equal(first.cancel(waiting.id), false);
  assert.equal(second.claimNext(), null, "interrupted runs are never automatically queued");
  const rerun = second.requeue(active.id)!;
  assert.notEqual(rerun.id, active.id);
  assert.equal(rerun.commit, active.commit);
  assert.deepEqual(first.claimNext()?.plannedSteps, PLAN.steps);
  assert.equal(first.getRun(rerun.id)?.status, "running");
  assert.equal(first.getRun(active.id)?.status, "interrupted");
});

function completeMerge(store: Store, repoId: string, head: string) {
  const task = research(store, repoId);
  store.setStatus(task.id, "merging");
  store.completeMerge(task.id, "Merged", { merge: { commit: null, head } });
  return task.id;
}

test("merge completion rolls back if its after-merge intent cannot be saved", (t) => {
  const store = open(t);
  const repo = store.addRepo({ path: "/site" });
  const task = research(store, repo.id);
  store.afterMerge.setConfig(repo.id, { ...store.afterMerge.config(repo.id), enabled: true, steps: PLAN.steps });
  store.updateTask(task.id, { status: "merging", worktree: "/worktree" });
  store.db.exec(`CREATE TRIGGER fail_intent BEFORE INSERT ON after_merge_pending
    BEGIN SELECT RAISE(ABORT, 'intent write failed'); END`);
  assert.throws(() => store.completeMerge(task.id, "Merged", { merge: { head: "landed" } }), /intent write failed/);
  assert.equal(store.getTask(task.id)?.status, "merging");
  assert.equal(store.getTask(task.id)?.worktree, "/worktree");
  assert.ok(!store.listEvents(task.id).some(({ message }) => message === "Merged"));
});

test("a failed queue write preserves the merge and its original steps for exactly one recovery", (t) => {
  const file = tempDb(t);
  const store = open(t, file);
  const repo = store.addRepo({ path: "/site" });
  const older = store.afterMerge.enqueue(repo.id, research(store, repo.id).id, "older", PLAN.steps);
  store.afterMerge.setConfig(repo.id, { ...store.afterMerge.config(repo.id), enabled: true, steps: PLAN.steps });
  const taskId = completeMerge(store, repo.id, "landed");
  store.db.exec(`CREATE TRIGGER fail_run BEFORE INSERT ON after_merge_runs
    BEGIN SELECT RAISE(ABORT, 'run write failed'); END`);
  assert.throws(() => store.afterMerge.claimNext(), /run write failed/);
  assert.equal(store.getTask(taskId)?.status, "merged");
  assert.deepEqual(store.afterMerge.listForTask(taskId), []);
  assert.equal(store.afterMerge.getRun(older.id)?.status, "queued");

  const reopened = open(t, file);
  reopened.db.exec("DROP TRIGGER fail_run");
  reopened.afterMerge.setConfig(repo.id, { ...reopened.afterMerge.config(repo.id), enabled: false, steps: [] });
  reopened.completeMerge(taskId, "Merged again", { merge: { head: "different" } });
  const run = reopened.afterMerge.claimNext()!;
  assert.deepEqual([run.taskId, run.commit, run.plannedSteps], [taskId, "landed", PLAN.steps]);
  assert.equal(store.afterMerge.getRun(older.id)?.status, "superseded");
  assert.equal(store.afterMerge.claimNext(), null);
  assert.equal(store.afterMerge.finish(run.id, "passed", null), true);
  assert.equal(reopened.afterMerge.claimNext(), null);
  assert.deepEqual(store.afterMerge.listForTask(taskId).map(({ id }) => id), [run.id]);
  assert.equal(store.listEvents(taskId).filter(({ message }) => message === "After-merge steps queued").length, 1);
});

test("disabled or empty plans stage nothing and a newer rerun supersedes pending merges", (t) => {
  const store = open(t);
  const repo = store.addRepo({ path: "/site" });
  const { afterMerge } = store;
  const config = afterMerge.config(repo.id);
  const unconfigured = completeMerge(store, repo.id, "unconfigured");
  afterMerge.setConfig(repo.id, { ...config, enabled: true });
  const empty = completeMerge(store, repo.id, "empty");
  afterMerge.setConfig(repo.id, { ...config, steps: PLAN.steps });
  const disabled = completeMerge(store, repo.id, "disabled");
  const prior = afterMerge.enqueue(repo.id, research(store, repo.id).id, "prior", PLAN.steps);
  assert.equal(afterMerge.cancel(prior.id), true);
  afterMerge.setConfig(repo.id, { ...config, enabled: true, steps: PLAN.steps });
  const older = completeMerge(store, repo.id, "older");
  const newer = completeMerge(store, repo.id, "newer");
  const rerun = afterMerge.requeue(prior.id);
  assert.deepEqual(afterMerge.listForRepo(repo.id, 10).map(({ commit, status }) => [commit, status]), [
    ["prior", "queued"], ["newer", "superseded"], ["older", "superseded"], ["prior", "cancelled"],
  ]);
  assert.equal(afterMerge.claimNext()?.id, rerun?.id);
  for (const id of [unconfigured, empty, disabled]) assert.deepEqual(afterMerge.listForTask(id), []);
  for (const id of [older, newer]) assert.equal(afterMerge.listForTask(id).length, 1);
});

test("keeps the newest 256 KiB of UTF-8 logs and prunes old logs while preserving results and rerun steps", (t) => {
  const store = open(t);
  const { afterMerge } = store;
  const run = afterMerge.enqueue("site", "task", "abc", PLAN.steps);
  const result: AfterMergeStepResult = { command: "build", status: "passed", exitCode: 0, durationMs: 10, logs: "😀".repeat(70_000) };
  assert.equal(afterMerge.recordStep(run.id, result), false);
  assert.equal(afterMerge.claimNext()?.id, run.id);
  assert.equal(afterMerge.recordStep(run.id, result), true);
  assert.equal(Buffer.byteLength(afterMerge.getRun(run.id)!.steps[0]!.logs), 256 * 1024);
  const failed: AfterMergeStepResult = { ...result, status: "failed", exitCode: 1, logs: "x".repeat(1001) };
  assert.equal(afterMerge.recordStep(run.id, failed), true);
  assert.equal(afterMerge.finish(run.id, "failed", "Build failed"), true);
  assert.equal(afterMerge.recordStep(run.id, failed), false);
  assert.deepEqual(afterMerge.getRun(run.id)?.steps, [{ ...result, logs: "😀".repeat(65_285) }, failed]);
  store.db.prepare("UPDATE after_merge_runs SET finished_at = ? WHERE id = ?").run(AT, run.id);
  const active = afterMerge.requeue(run.id)!;
  assert.deepEqual(afterMerge.claimNext()?.plannedSteps, PLAN.steps);
  assert.equal(afterMerge.recordStep(active.id, failed), true);
  store.pruneTaskHistory("2026-11-22T12:00:00.000Z", 1);
  const pruned = afterMerge.getRun(run.id)!;
  assert.equal(pruned.status, "failed");
  assert.equal(pruned.error, "Build failed");
  assert.deepEqual(pruned.steps, [{ ...result, logs: "" }, { ...failed, logs: "" }]);
  assert.deepEqual(afterMerge.getRun(active.id)?.steps, [failed]);
  assert.ok(afterMerge.requeue(run.id));
  assert.equal(afterMerge.finish(active.id, "passed", null), true);
  assert.deepEqual(afterMerge.claimNext()?.plannedSteps, PLAN.steps);
});

test("overview includes defaults and a repo's configured steps, latest run, and reconciled proposal", (t) => {
  const store = open(t);
  const site = store.addRepo({ path: "/site" });
  const app = store.addRepo({ path: "/app" });
  const { afterMerge } = store;
  const proposal = propose(store, site.id);
  store.updateTask(proposal.researchTaskId, { status: "done", report: REPORT });
  afterMerge.setConfig(site.id, { ...afterMerge.config(site.id), enabled: true, steps: PLAN.steps });
  const run = afterMerge.enqueue(site.id, "task", "abc", PLAN.steps);
  const repos = store.overview(FACTORY).repos;
  assert.deepEqual(repos.find((r) => r.id === app.id)?.afterMerge, { enabled: false, steps: 0, lastRun: null, proposal: null });
  assert.deepEqual(repos.find((r) => r.id === site.id)?.afterMerge, { enabled: true, steps: 1,
    lastRun: { id: run.id, status: "queued", taskId: run.taskId, finishedAt: null },
    proposal: { id: proposal.id, status: "needs_review" },
  });
});

test("migration preserves existing repo, task, settings and operator rows and is safe to reopen", (t) => {
  const file = tempDb(t);
  const old = new Store(file);
  const repo = old.addRepo({ path: "/site" });
  const task = research(old, repo.id);
  const operator = old.access.createOperator({ username: "robin", name: "Robin", role: "operator", passwordHash: "hash", at: AT });
  old.setRepoChecks(repo.id, ["npm test"]);
  old.db.exec(`DROP TABLE after_merge_pending; DROP TABLE after_merge_runs;
    DROP TABLE after_merge_proposals; DROP TABLE after_merge_editors; DROP TABLE after_merge_changes`);
  old.close();
  const migrated = open(t, file);
  assert.deepEqual(migrated.getRepo(repo.id), repo);
  assert.deepEqual(migrated.getTask(task.id), task);
  assert.deepEqual(migrated.repoChecks(repo.id), ["npm test"]);
  assert.deepEqual(migrated.access.operatorById(operator.id), operator);
  assert.ok(migrated.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'after_merge_pending'").get());
  const indexes = migrated.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'after_merge_%'")
    .pluck().all();
  for (const name of ["after_merge_runs_repo_status", "after_merge_runs_task", "after_merge_changes_repo"]) assert.ok(indexes.includes(name));
  assert.equal(migrated.afterMerge.grant(repo.id, operator.id, HOST, AT), true);
  const run = migrated.afterMerge.enqueue(repo.id, task.id, "abc", PLAN.steps);
  const reopened = open(t, file);
  assert.ok(reopened.afterMerge.isEditor(repo.id, operator.id));
  assert.deepEqual(reopened.afterMerge.getRun(run.id), run);
});
