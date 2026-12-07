import "../src/application.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Store } from "@crane/storage";
import { OperatorActions } from "@crane/factory/actions";
import { Factory } from "@crane/factory/runtime";
import { SimulatedDriver } from "@crane/agent-drivers";
import { afterMergeDir } from "@crane/backend-runtime";
import type { AfterMergeStep, Repo } from "@crane/contracts";
import { AfterMergeRunner } from "../packages/factory/src/after-merge-run.js";
import { onFixtureCleanup, temporaryRoot, testHome } from "./support/fixtures.js";
import { sh } from "./support/git.js";

const HOST = { kind: "host", name: "Host" } as const;

async function setup(t: TestContext) {
  testHome(t);
  const root = temporaryRoot(t, "crane-after-merge-run-");
  const checkout = join(root, "checkout");
  sh(root, "init", "-q", "-b", "main", checkout);
  writeFileSync(join(checkout, "README.md"), "hi\n");
  sh(checkout, "add", "README.md");
  sh(checkout, "commit", "-q", "-m", "start");
  const store = new Store(join(root, "crane.db"));
  onFixtureCleanup(t, () => store.close());
  const actions = new OperatorActions(store);
  const repo = await actions.connectRepo(HOST, checkout, "site");
  store.setRepoChecks(repo.id, ["true"]);
  return { root, store, actions, repo, checkout };
}

function save(store: Store, repo: Repo, steps: string[], enabled = true) {
  const saved: AfterMergeStep[] = steps.map((command) => ({ command, purpose: "" }));
  store.afterMerge.setConfig(repo.id, { enabled, steps: saved, prompt: null, savedAt: null, savedBy: HOST });
  return saved;
}

function runner(t: TestContext, store: Store) {
  const r = new AfterMergeRunner({ store, log: () => {}, note: (taskId, message) => store.addEvent(taskId, "note", message) });
  onFixtureCleanup(t, () => r.stop());
  return r;
}

function mergedTask(store: Store, repo: Repo) {
  const task = store.createTask({ kind: "maintenance", title: "Change", brief: "", repoId: repo.id, autonomy: "propose" });
  store.setStatus(task.id, "merged", "Merged into main");
  return task;
}

const notes = (store: Store, taskId: string) => store.listEvents(taskId).map((e) => e.message);

const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 1000 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), `timed out waiting for ${what}`);
};

test("after-merge: a merge runs the saved steps in a scratch worktree of the merged commit, never the checkout", async (t) => {
  const { store, actions, repo, checkout } = await setup(t);
  save(store, repo, ["pwd", "git rev-parse HEAD", "git status --porcelain --branch | head -1"]);
  const task = actions.createTask({ kind: "maintenance", title: "Add a note", brief: "", repoId: repo.id, autonomy: "propose" });
  const factory = new Factory(store, new SimulatedDriver(2), { crewSize: 1, tickMs: 10, buildDashboard: false });
  const stopFactory = onFixtureCleanup(t, () => factory.stop());
  factory.start();
  try {
    await until(() => store.getTask(task.id)?.status === "needs_review", "the work to finish");
    await actions.approve(task.id);
    await until(() => store.afterMerge.listForTask(task.id)[0]?.status === "passed", "the after-merge steps to pass");
    const merged = store.getTask(task.id)!;
    const head = sh(checkout, "rev-parse", "main");
    assert.equal(merged.status, "merged", "after-merge results never change the task's status");
    const [run] = store.afterMerge.listForTask(task.id);
    const [pwd, revParse, status] = run!.steps;
    assert.equal(run!.commit, head);
    assert.equal(revParse!.logs.trim(), head, "the steps ran at the merged commit");
    assert.equal(pwd!.logs.trim(), join(realpathSync(afterMergeDir()), run!.id), "they ran in the run's scratch worktree");
    assert.ok(!pwd!.logs.trim().startsWith(realpathSync(checkout)), "not the operator's checkout");
    assert.match(status!.logs, /no branch|HEAD/, "the scratch worktree is detached");
    assert.ok(!existsSync(join(afterMergeDir(), run!.id)), "the scratch worktree is removed");
    assert.ok(!sh(checkout, "worktree", "list").includes(run!.id), "git no longer lists it");
    const messages = notes(store, task.id);
    assert.ok(messages.includes("After-merge steps queued"), messages.join("\n"));
    assert.ok(messages.includes("After-merge steps passed"), messages.join("\n"));
  } finally { await stopFactory(); }
});

test("after-merge: a failed step stops the run, skips the rest and notes the failure", async (t) => {
  const { root, store, repo, checkout } = await setup(t);
  const marker = join(root, "later.txt");
  const task = mergedTask(store, repo);
  store.afterMerge.enqueue(repo.id, task.id, sh(checkout, "rev-parse", "HEAD"),
    save(store, repo, ["true", "echo broke; exit 3", `echo ran > '${marker}'`]));
  const r = runner(t, store);
  await r.start();
  await r.idle();
  const [run] = store.afterMerge.listForTask(task.id);
  assert.equal(run!.status, "failed");
  assert.deepEqual(run!.steps.map((s) => s.status), ["passed", "failed", "skipped"]);
  assert.equal(run!.steps[1]!.exitCode, 3);
  assert.match(run!.steps[1]!.logs, /broke/);
  assert.ok(!existsSync(marker), "the step after the failure never ran");
  assert.ok(notes(store, task.id).includes("After-merge step failed: echo broke; exit 3"));
  assert.equal(store.getTask(task.id)!.status, "merged");
});

test("after-merge: stopping leaves the run interrupted, and a restart reruns nothing", async (t) => {
  const { root, store, repo, checkout } = await setup(t);
  const started = join(root, "started.txt");
  const after = join(root, "after.txt");
  const task = mergedTask(store, repo);
  store.afterMerge.enqueue(repo.id, task.id, sh(checkout, "rev-parse", "HEAD"),
    save(store, repo, [`echo go > '${started}'; sleep 30`, `echo ran > '${after}'`]));
  const first = runner(t, store);
  await first.start();
  await until(() => existsSync(started), "the first step to start");
  await first.stop();
  const [run] = store.afterMerge.listForTask(task.id);
  assert.equal(run!.status, "interrupted");
  assert.ok(notes(store, task.id).some((m) => m.startsWith("After-merge steps were interrupted because the factory stopped")));
  assert.deepEqual(readdirSync(afterMergeDir()), [], "its scratch worktree is removed");

  const second = runner(t, store);
  await second.start();
  await second.idle();
  assert.deepEqual(store.afterMerge.listForTask(task.id).map((r) => r.status), ["interrupted"], "nothing reruns it");
  assert.ok(!existsSync(after));
});

test("after-merge: a run a crashed factory left running is interrupted on start and not rerun", async (t) => {
  const { root, store, repo, checkout } = await setup(t);
  const marker = join(root, "ran.txt");
  const task = mergedTask(store, repo);
  store.afterMerge.enqueue(repo.id, task.id, sh(checkout, "rev-parse", "HEAD"), save(store, repo, [`echo ran > '${marker}'`]));
  assert.ok(store.afterMerge.claimNext(), "the crashed factory had claimed it");
  const r = runner(t, store);
  await r.start();
  await r.idle();
  assert.deepEqual(store.afterMerge.listForTask(task.id).map((run) => run.status), ["interrupted"]);
  assert.ok(notes(store, task.id).includes("After-merge steps were interrupted by a restart. An after-merge editor can rerun them"));
  assert.ok(!existsSync(marker));
});

test("after-merge: a superseded run doesn't execute, and the queued run keeps the steps saved when queued", async (t) => {
  const { root, store, repo, checkout } = await setup(t);
  const marker = join(root, "runs.txt");
  const head = sh(checkout, "rev-parse", "HEAD");
  const older = mergedTask(store, repo);
  const newer = mergedTask(store, repo);
  store.afterMerge.enqueue(repo.id, older.id, head, save(store, repo, [`echo older >> '${marker}'`]));
  store.afterMerge.enqueue(repo.id, newer.id, head, save(store, repo, [`echo newer >> '${marker}'`]));
  save(store, repo, [`echo edited >> '${marker}'`]);
  const r = runner(t, store);
  await r.start();
  await r.idle();
  assert.equal(store.afterMerge.listForTask(older.id)[0]!.status, "superseded");
  assert.equal(store.afterMerge.listForTask(newer.id)[0]!.status, "passed");
  assert.equal(readFileSync(marker, "utf8"), "newer\n");
});

test("after-merge: startup runs a pending merge with the steps saved at landing", async (t) => {
  const { store, repo, checkout } = await setup(t);
  const task = store.createTask({ kind: "maintenance", title: "Change", brief: "", repoId: repo.id, autonomy: "propose" });
  const head = sh(checkout, "rev-parse", "HEAD");
  save(store, repo, ["git rev-parse HEAD"]);
  store.setStatus(task.id, "merging");
  store.completeMerge(task.id, "Merged into main", { merge: { head } });
  assert.deepEqual(store.afterMerge.listForTask(task.id), []);
  save(store, repo, ["exit 1"], false);
  const r = runner(t, store);
  await r.start();
  await r.idle();
  const runs = store.afterMerge.listForTask(task.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.status, "passed");
  assert.equal(runs[0]?.steps[0]?.logs.trim(), head);
  assert.equal(store.getTask(task.id)?.status, "merged");
});

test("after-merge: credentials are removed from stored logs, which are capped", async (t) => {
  const { store, repo, checkout } = await setup(t);
  const task = mergedTask(store, repo);
  store.afterMerge.enqueue(repo.id, task.id, sh(checkout, "rev-parse", "HEAD"), save(store, repo, [
    "head -c 700000 /dev/zero | tr '\\0' a",
    "echo AWS_SECRET_ACCESS_KEY=wJalrSECRETvalue; echo 'Authorization: Bearer tok3nvalue'; echo https://deploy:hunter2pass@example.com/x",
  ]));
  const r = runner(t, store);
  await r.start();
  await r.idle();
  const [run] = store.afterMerge.listForTask(task.id);
  assert.equal(run!.status, "passed");
  // The store keeps the newest output, so the large first step gives way to the last.
  const logs = run!.steps[1]!.logs;
  for (const secret of ["wJalrSECRETvalue", "tok3nvalue", "hunter2pass"]) assert.ok(!logs.includes(secret), logs);
  assert.match(logs, /REDACTED/);
  const total = run!.steps.reduce((n, s) => n + Buffer.byteLength(s.logs), 0);
  assert.ok(total <= 256 * 1024, `stored ${total} bytes`);
});
