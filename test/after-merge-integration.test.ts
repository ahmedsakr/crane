import "../src/application.js";
import assert from "node:assert/strict";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { SimulatedDriver } from "@crane/agent-drivers";
import { afterMergeDir, craneHome, dbPath } from "@crane/backend-runtime";
import type { AfterMergeChange, AfterMergeProposal, AfterMergeRun, AfterMergeStep, AfterMergeView } from "@crane/contracts";
import { OperatorActions } from "@crane/factory/actions";
import { Factory } from "@crane/factory/runtime";
import { createApp } from "@crane/http-server";
import { Store } from "@crane/storage";
import { runCli } from "../src/cli/program.js";
import { call, cookieFrom } from "./support/api-client.js";
import { onFixtureCleanup, temporaryRoot, testHome } from "./support/fixtures.js";
import { sh } from "./support/git.js";

const HOST = { kind: "host", name: "Test host" } as const;
const PROMPT = "build and deploy with the aws cli";
const FEEDBACK = "Use a build check before publishing";
const PASSWORD = "test password for the integration";
const steps = (...commands: string[]): AfterMergeStep[] => commands.map((command) => ({ command, purpose: "Verify the merged checkout" }));
const denied = { status: 403 };

async function read<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  const body = await res.text();
  assert.equal(res.status, status, body);
  return JSON.parse(body) as T;
}

async function until<T>(description: string, get: () => T | false | undefined): Promise<T> {
  for (let i = 0; i < 1500; i++) {
    const value = get();
    if (value) return value;
    await delay(10);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function disposableRepo(t: TestContext) {
  const root = temporaryRoot(t, "crane-after-merge-integration-");
  const checkout = join(root, "checkout");
  const remote = join(root, "remote.git");
  sh(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  sh(root, "init", "--quiet", "--initial-branch=main", checkout);
  writeFileSync(join(checkout, ".gitignore"), "node_modules/\n");
  writeFileSync(join(checkout, "package.json"), JSON.stringify({ name: "storefront", version: "1.0.0" }));
  writeFileSync(join(checkout, "package-lock.json"), JSON.stringify({
    name: "storefront", version: "1.0.0", lockfileVersion: 3,
    packages: { "": { name: "storefront", version: "1.0.0" } },
  }));
  sh(checkout, "add", ".");
  sh(checkout, "commit", "--quiet", "-m", "Initial storefront");
  sh(checkout, "remote", "add", "origin", remote);
  sh(checkout, "push", "--quiet", "--set-upstream", "origin", "main");
  return { checkout, remote };
}

async function setup(t: TestContext) {
  testHome(t);
  const { checkout, remote } = disposableRepo(t);
  const store = new Store(dbPath());
  onFixtureCleanup(t, () => store.close());
  const actions = new OperatorActions(store);
  const repo = await actions.connectRepo(HOST, checkout, "storefront");
  actions.configureChecks(HOST, repo.id, ["true"]);
  const app = createApp(store, { log: () => {} });
  const path = `/api/repos/${repo.id}/after-merge`;
  const add = async (username: string, role: "admin" | "operator") => {
    const operator = await actions.addOperator(HOST, { username, name: username, role, password: PASSWORD });
    const res = await call(app, "POST", "/api/auth/sign-in", { body: { username, password: PASSWORD } });
    assert.equal(res.status, 200);
    const cookie = cookieFrom(res);
    return {
      actor: { kind: "operator", id: operator.id, name: operator.name } as const,
      request: (method: string, url: string, body?: unknown) => call(app, method, url, { body, cookie }),
    };
  };
  const start = () => {
    const factory = new Factory(store, new SimulatedDriver(2), { crewSize: 1, tickMs: 10, buildDashboard: false });
    const stop = onFixtureCleanup(t, () => factory.stop());
    factory.start();
    return stop;
  };
  return { store, repo, actions, checkout, remote, app, path, add, start };
}

type Site = Awaited<ReturnType<typeof setup>>;
type Operator = Awaited<ReturnType<Site["add"]>>;

function ready(site: Site, id: string) {
  return until("discovery to finish", () => {
    const proposal = site.actions.afterMerge.getProposal(id);
    if (proposal.status === "blocked") assert.fail(proposal.error ?? "Discovery blocked");
    return proposal.status === "needs_review" && proposal;
  });
}

async function discover(site: Site, reader: Operator) {
  const { actions: { afterMerge }, path, store, repo } = site;
  const baseline = afterMerge.listChanges(repo.id);
  const started = await read<AfterMergeProposal>(
    reader.request("POST", `${path}/discover`, { prompt: PROMPT, driver: "simulated" }), 201);
  const original = await ready(site, started.id);
  assert.equal(store.getTask(original.researchTaskId)?.autonomy, "observe");
  assert.deepEqual(original.createdBy, reader.actor);
  assert.equal(original.plan?.steps.length, 2);
  assert.ok(original.plan?.requirements.length);
  assert.ok(original.plan?.risks.length);
  const url = `/api/after-merge/proposals/${started.id}`;
  const revised = await read<AfterMergeProposal>(reader.request("POST", `${url}/feedback`, { revision: original.revision, text: FEEDBACK }));
  const proposal = await ready(site, revised.id);
  assert.notEqual(proposal.researchTaskId, original.researchTaskId);
  assert.equal(store.getTask(proposal.researchTaskId)?.autonomy, "observe");
  assert.match(store.getTask(proposal.researchTaskId)!.brief, /Use a build check before publishing/);
  assert.deepEqual(proposal.feedback.map(({ text, by }) => [text, by]), [[FEEDBACK, reader.actor]]);
  assert.deepEqual(await read(reader.request("GET", url)), proposal);
  const { id, revision } = proposal;
  assert.throws(() => afterMerge.approve(reader.actor, id, revision), denied);
  assert.throws(() => afterMerge.editPlan(reader.actor, id, revision, steps("true")), denied);
  assert.throws(() => afterMerge.setEnabled(reader.actor, repo.id, true), denied);
  await read(reader.request("POST", `${url}/approve`, { revision }), 403);
  await read(reader.request("PUT", `${url}/plan`, { revision, steps: steps("true") }), 403);
  await read(reader.request("PUT", `${path}/enabled`, { enabled: true }), 403);
  assert.deepEqual(afterMerge.listChanges(repo.id), baseline);
  return { proposal, url };
}

async function merge(site: Site, by: Operator, title: string) {
  const { actions, repo, store } = site;
  const task = actions.createTask({ kind: "maintenance", title, brief: "", repoId: repo.id, autonomy: "propose" }, by.actor);
  await until("work ready for approval", () => store.getTask(task.id)?.status === "needs_review");
  await read(by.request("POST", `/api/tasks/${task.id}/approve`));
  await until("task merged", () => store.getTask(task.id)?.status === "merged");
  return task.id;
}

const taskRunsUrl = (id: string) => `/api/tasks/${id}/after-merge-runs`;
const runUrl = (run: AfterMergeRun) => `/api/after-merge/runs/${run.id}`;

async function show(store: Store, taskId: string) {
  const output: string[] = [];
  const log = console.log;
  try {
    console.log = (value: string) => output.push(value);
    await runCli(["node", "crane", "show", taskId, "--events", "--json"], store);
  } finally {
    console.log = log;
  }
  return JSON.parse(output.join("\n")) as { afterMergeRuns: AfterMergeRun[] };
}

test("after-merge integration: discovery and feedback lead to an attributed configuration and a real merge", async (t) => {
  const site = await setup(t);
  const { actions: { afterMerge }, app, checkout, remote, repo, path, store } = site;
  const loopback = await read<AfterMergeView>(call(app, "PUT", `${path}/steps`, { body: { steps: steps("true") } }));
  assert.deepEqual([loopback.canChange, loopback.canManageEditors, loopback.config.savedBy],
    [true, true, { kind: "host", name: "dashboard" }]);
  await read(call(app, "DELETE", `${path}/steps`));
  const admin = await site.add("sam", "admin");
  const editor = await site.add("lee", "operator");
  const reader = await site.add("kim", "operator");
  await read(call(app, "GET", path), 401);
  const baseline = afterMerge.listChanges(repo.id);
  site.start();
  const { proposal, url } = await discover(site, reader);
  await read(admin.request("POST", `${path}/editors`, { username: "lee" }));
  const plan = steps("test -d node_modules && pwd", "git rev-parse HEAD", "test -z \"$(git branch --show-current)\"", "echo AWS_SECRET_ACCESS_KEY=afterMergeFixtureSecret");
  const edited = await read<AfterMergeProposal>(editor.request("PUT", `${url}/plan`, { revision: proposal.revision, steps: plan }));
  assert.deepEqual(edited.plan?.steps, plan);
  const saved = await read<AfterMergeView>(editor.request("POST", `${url}/approve`, { revision: edited.revision, enable: false }));
  assert.deepEqual([saved.config.enabled, saved.config.steps, saved.config.savedBy], [false, plan, editor.actor]);
  await read(editor.request("PUT", `${path}/enabled`, { enabled: true }));
  const taskId = await merge(site, reader, "Change the storefront");
  const [run] = await until("the after-merge run to pass", () => {
    const runs = afterMerge.listTaskRuns(taskId);
    return runs[0]?.status === "passed" && runs;
  });
  assert.ok(run);
  assert.equal(run.commit, sh(remote, "rev-parse", "main"));
  assert.equal(run.steps[1]?.logs.trim(), run.commit);
  assert.equal(run.steps[0]?.logs.trim(), join(realpathSync(afterMergeDir()), run.id));
  assert.equal(run.steps[2]?.status, "passed");
  assert.match(run.steps[3]!.logs, /REDACTED/);
  assert.doesNotMatch(run.steps[3]!.logs, /afterMergeFixtureSecret/);
  assert.ok(!existsSync(join(afterMergeDir(), run.id)));
  assert.ok(!existsSync(join(checkout, "node_modules")));
  assert.equal(store.getTask(taskId)?.status, "merged");
  assert.deepEqual(await read(reader.request("GET", taskRunsUrl(taskId))), [run]);
  assert.deepEqual((await show(store, taskId)).afterMergeRuns, [run]);
  await refuseRunChanges(site, reader, run);
  await read(admin.request("DELETE", `${path}/editors/lee`));
  assert.equal((await read<AfterMergeView>(editor.request("GET", path))).canChange, false);
  await read(admin.request("POST", `${path}/editors`, { username: "lee" }));
  await read(admin.request("DELETE", `/api/operators/${editor.actor.id}`));
  assert.throws(() => afterMerge.setEnabled(editor.actor, repo.id, false), denied);
  await read(editor.request("PUT", `${path}/enabled`, { enabled: false }), 401);
  assert.deepEqual(afterMerge.view(admin.actor, repo.id).editors, []);
  const changes = await read<AfterMergeChange[]>(reader.request("GET", `${path}/changes`));
  assert.deepEqual(changes.slice(0, -baseline.length).map(({ action, by }) => [action, by]), [
    ["granted", admin.actor], ["revoked", admin.actor], ["enabled", editor.actor],
    ["saved", editor.actor], ["edited", editor.actor], ["granted", admin.actor],
  ]);
});

async function refuseRunChanges(site: Site, reader: Operator, run: AfterMergeRun) {
  const { afterMerge } = site.actions;
  assert.throws(() => afterMerge.rerun(reader.actor, run.id), denied);
  assert.throws(() => afterMerge.cancel(reader.actor, run.id), denied);
  await read(reader.request("POST", `${runUrl(run)}/rerun`), 403);
  await read(reader.request("POST", `${runUrl(run)}/cancel`), 403);
}

function runStatus(site: Site, taskId: string, status: AfterMergeRun["status"]) {
  return until(status, () => {
    const [run] = site.actions.afterMerge.listTaskRuns(taskId);
    return run?.status === status && run;
  });
}

test("after-merge integration: failure, idle rerun, supersede, cancellation, interruption and off", async (t) => {
  const site = await setup(t);
  const { actions: { afterMerge }, repo, store } = site;
  const admin = await site.add("sam", "admin");
  afterMerge.setSteps(HOST, repo.id, steps("echo failed; exit 3", "touch should-not-run"));
  afterMerge.setEnabled(HOST, repo.id, true);
  const stop = site.start();
  const failedTask = await merge(site, admin, "Merge with failing steps");
  const failed = await runStatus(site, failedTask, "failed");
  assert.deepEqual(failed.steps.map(({ status, exitCode }) => [status, exitCode]), [["failed", 3], ["skipped", null]]);
  // A request made after the factory is idle must wake up without another merge.
  const retry = await read<AfterMergeRun>(admin.request("POST", `${runUrl(failed)}/rerun`));
  assert.equal((await runStatus(site, failedTask, "failed")).id, retry.id);

  afterMerge.setSteps(HOST, repo.id, steps(
    'touch "$CRANE_HOME/after-merge-started"; while [ ! -f "$CRANE_HOME/after-merge-continue" ]; do sleep 1; done',
    "echo finished",
  ));
  const slowTask = await merge(site, admin, "Merge with slow steps");
  const slow = await runStatus(site, slowTask, "running");
  await until("the slow step to start", () => existsSync(join(craneHome(), "after-merge-started")));
  const older = afterMerge.rerun(admin.actor, failed.id);
  const newer = await read<AfterMergeRun>(admin.request("POST", `${runUrl(failed)}/rerun`));
  const superseded = afterMerge.listTaskRuns(failedTask).find(({ id }) => id === older.id);
  assert.deepEqual([superseded?.status, superseded?.steps], ["superseded", []]);
  assert.equal((await read<AfterMergeRun>(admin.request("POST", `${runUrl(newer)}/cancel`))).status, "cancelled");
  await stop();
  assert.equal((await runStatus(site, slowTask, "interrupted")).id, slow.id);
  assert.ok(!existsSync(join(afterMergeDir(), slow.id)));

  afterMerge.setEnabled(HOST, repo.id, false);
  writeFileSync(join(craneHome(), "after-merge-continue"), "");
  site.start();
  const offTask = await merge(site, admin, "Merge with execution off");
  assert.deepEqual(afterMerge.listTaskRuns(offTask), []);
  assert.deepEqual(afterMerge.listTaskRuns(failedTask).map(({ id, status }) => [id, status]),
    [[newer.id, "cancelled"], [older.id, "superseded"], [retry.id, "failed"], [failed.id, "failed"]]);
  assert.deepEqual(afterMerge.listTaskRuns(slowTask).map(({ id, status }) => [id, status]), [[slow.id, "interrupted"]]);
  const resumed = await read<AfterMergeRun>(admin.request("POST", `${runUrl(slow)}/rerun`));
  const passed = await runStatus(site, slowTask, "passed");
  assert.deepEqual([passed.id, passed.commit, passed.steps[1]?.logs.trim()], [resumed.id, slow.commit, "finished"]);
  for (const id of [failedTask, slowTask, offTask]) assert.equal(store.getTask(id)?.status, "merged");
  assert.deepEqual(afterMerge.listChanges(repo.id)
    .filter(({ action }) => action === "rerun" || action === "cancelled").map(({ action, by }) => [action, by]),
    [["rerun", admin.actor], ["cancelled", admin.actor], ["rerun", admin.actor], ["rerun", admin.actor], ["rerun", admin.actor]]);
});
