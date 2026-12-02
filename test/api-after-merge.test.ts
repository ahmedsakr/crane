import "../src/application.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { AfterMergeChange, AfterMergeEditor, AfterMergeProposal, AfterMergeRun, AfterMergeView, Overview } from "@crane/contracts";
import { OperatorActions } from "@crane/factory/actions";
import { createApp } from "@crane/http-server";
import { Store } from "@crane/storage";
import { call, cookieFrom } from "./support/api-client.js";

const HOST = { kind: "host", name: "dashboard" } as const;
const PASSWORD = "test password for after-merge";
const STEPS = [{ command: "npm run build", purpose: "Build the app" }];

function fixture(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const actions = new OperatorActions(store);
  const app = createApp(store, { log: () => {} });
  const repo = store.addRepo({ path: "/shop" });
  const repoPath = `/api/repos/${repo.id}/after-merge`;
  const request = (method: string, path: string, body?: unknown, cookie?: string) =>
    call(app, method, path, { body, cookie });
  const add = async (username: string, role: "admin" | "operator") => {
    const operator = await actions.addOperator(HOST, { username, name: username, role, password: PASSWORD });
    const res = await request("POST", "/api/auth/sign-in", { username, password: PASSWORD });
    assert.equal(res.status, 200);
    return { cookie: cookieFrom(res), actor: { kind: "operator", id: operator.id, name: operator.name } as const };
  };
  return { store, request, repo, repoPath, add };
}

async function json<T>(request: Promise<Response>, expected = 200): Promise<T> {
  const response = await request;
  const body = await response.json() as T;
  assert.equal(response.status, expected, JSON.stringify(body));
  return body;
}

test("after-merge API: editors configure steps, admins manage editors, and views reflect the caller", async (t) => {
  const { request, repo, repoPath, add } = fixture(t);
  const admin = await add("sam", "admin");
  const editor = await add("lee", "operator");
  const view = (cookie: string) => json<AfterMergeView>(request("GET", repoPath, undefined, cookie));

  const beforeGrant = await view(editor.cookie);
  assert.deepEqual([beforeGrant.canChange, beforeGrant.canManageEditors], [false, false]);
  const asAdmin = await view(admin.cookie);
  assert.deepEqual([asAdmin.canChange, asAdmin.canManageEditors], [true, true]);
  const granted = await json<AfterMergeEditor[]>(request("POST", `${repoPath}/editors`, { username: "lee" }, admin.cookie));
  assert.deepEqual(granted.map((entry) => entry.username), ["lee"]);
  const afterGrant = await view(editor.cookie);
  assert.deepEqual([afterGrant.canChange, afterGrant.canManageEditors], [true, false]);
  await json(request("POST", `${repoPath}/editors`, { username: "lee" }, editor.cookie), 403);
  await json(request("DELETE", `${repoPath}/editors/lee`, undefined, editor.cookie), 403);

  const saved = await json<AfterMergeView>(request("PUT", `${repoPath}/steps`, { steps: STEPS }, editor.cookie));
  assert.deepEqual(saved.config.steps, STEPS);
  assert.deepEqual(saved.config.savedBy, editor.actor);
  const enabled = await json<AfterMergeView>(request("PUT", `${repoPath}/enabled`, { enabled: true }, admin.cookie));
  assert.equal(enabled.config.enabled, true);
  const overview = await json<Overview>(request("GET", "/api/overview", undefined, editor.cookie));
  assert.deepEqual(overview.repos.find((entry) => entry.id === repo.id)?.afterMerge,
    { enabled: true, steps: 1, lastRun: null, proposal: null });
  const changes = await json<AfterMergeChange[]>(request("GET", `${repoPath}/changes`, undefined, editor.cookie));
  assert.deepEqual(changes.map(({ action, by }) => [action, by]), [
    ["enabled", admin.actor], ["saved", editor.actor], ["granted", admin.actor],
  ]);
  const cleared = await json<AfterMergeView>(request("DELETE", `${repoPath}/steps`, undefined, editor.cookie));
  assert.deepEqual([cleared.config.enabled, cleared.config.steps], [false, []]);
  assert.deepEqual(await json(request("DELETE", `${repoPath}/editors/lee`, undefined, admin.cookie)), []);
  assert.equal((await view(editor.cookie)).canChange, false);
});

test("after-merge API: an ungranted operator can discover and revise their own proposals only", async (t) => {
  const { store, request, repo, repoPath, add } = fixture(t);
  const admin = await add("sam", "admin");
  const reader = await add("kim", "operator");
  const discover = (cookie: string) => json<AfterMergeProposal>(
    request("POST", `${repoPath}/discover`, { prompt: "Build the app", driver: "simulated" }, cookie), 201);
  const started = await discover(admin.cookie);
  store.updateTask(started.researchTaskId, { status: "done", report: {
    summary: "Found the build command", findings: [], changedFiles: [],
    completion: { status: "completed", reason: "Found the build command", evidence: "package.json" },
    afterMergePlan: { summary: "Build the app", steps: STEPS, requirements: [], risks: [] },
  } });
  const proposalPath = `/api/after-merge/proposals/${started.id}`;
  const proposal = await json<AfterMergeProposal>(request("GET", proposalPath, undefined, admin.cookie));
  assert.equal(proposal.status, "needs_review");
  const task = store.createTask({ kind: "repo_feature", title: "Merged work", brief: "", repoId: repo.id, autonomy: "act" });
  const run = store.afterMerge.enqueue(repo.id, task.id, "a".repeat(40), STEPS);
  const runPath = `/api/after-merge/runs/${run.id}`;
  for (const [method, path, body] of [
    ["PUT", `${repoPath}/steps`, { steps: STEPS }],
    ["DELETE", `${repoPath}/steps`],
    ["PUT", `${repoPath}/enabled`, { enabled: true }],
    ["POST", `${repoPath}/editors`, { username: "kim" }],
    ["DELETE", `${repoPath}/editors/kim`],
    ["POST", `${proposalPath}/feedback`, { revision: proposal.revision, text: "Use make" }],
    ["PUT", `${proposalPath}/plan`, { revision: proposal.revision, steps: STEPS }],
    ["POST", `${proposalPath}/approve`, { revision: proposal.revision, enable: true }],
    ["POST", `${proposalPath}/discard`],
    ["POST", `${runPath}/rerun`],
    ["POST", `${runPath}/cancel`],
  ] as const) {
    const res = await request(method, path, body, reader.cookie);
    assert.equal(res.status, 403, `${method} ${path}: ${await res.text()}`);
  }

  assert.deepEqual(await json(request("GET", proposalPath, undefined, reader.cookie)), proposal);
  const own = await discover(reader.cookie);
  assert.deepEqual(own.createdBy, reader.actor);
  const research = store.getTask(own.researchTaskId);
  assert.deepEqual([research?.driver, research?.autonomy], ["simulated", "observe"]);
  store.updateTask(own.researchTaskId, { status: "failed" });
  const ownPath = `/api/after-merge/proposals/${own.id}`;
  const blocked = await json<AfterMergeProposal>(request("GET", ownPath, undefined, reader.cookie));
  assert.equal(blocked.status, "blocked");
  const revised = await json<AfterMergeProposal>(
    request("POST", `${ownPath}/feedback`, { revision: blocked.revision, text: "Use make" }, reader.cookie));
  assert.deepEqual(revised.feedback.map(({ text, by }) => [text, by]), [["Use make", reader.actor]]);
  assert.equal((await json<AfterMergeProposal>(request("POST", `${ownPath}/discard`, undefined, reader.cookie))).status, "discarded");

  assert.deepEqual(await json(request("GET", `${repoPath}/runs`, undefined, reader.cookie)), [run]);
  assert.deepEqual(await json(request("GET", `/api/tasks/${task.id}/after-merge-runs`, undefined, reader.cookie)), [run]);
  await json(request("POST", `${repoPath}/editors`, { username: "kim" }, admin.cookie));
  const cancelled = await json<AfterMergeRun>(request("POST", `${runPath}/cancel`, undefined, reader.cookie));
  assert.equal(cancelled.status, "cancelled");
  const retry = await json<AfterMergeRun>(request("POST", `${runPath}/rerun`, undefined, reader.cookie));
  assert.notEqual(retry.id, run.id);
  assert.deepEqual([retry.status, retry.commit], ["queued", run.commit]);
  const edited = await json<AfterMergeProposal>(
    request("PUT", `${proposalPath}/plan`, { revision: proposal.revision, steps: STEPS }, reader.cookie));
  assert.equal(edited.status, "needs_review");
  const approved = await json<AfterMergeView>(
    request("POST", `${proposalPath}/approve`, { revision: edited.revision, enable: false, steps: STEPS }, admin.cookie));
  assert.deepEqual([approved.config.enabled, approved.config.steps], [false, STEPS]);
});

test("after-merge API: every route returns 404 for a missing target", async (t) => {
  const { request } = fixture(t);
  const repo = "/api/repos/missing/after-merge";
  const proposal = "/api/after-merge/proposals/missing";
  const run = "/api/after-merge/runs/missing";
  for (const [method, path] of [
    ["GET", repo],
    ["PUT", `${repo}/steps`],
    ["DELETE", `${repo}/steps`],
    ["PUT", `${repo}/enabled`],
    ["POST", `${repo}/discover`],
    ["GET", `${repo}/runs`],
    ["GET", `${repo}/changes`],
    ["POST", `${repo}/editors`],
    ["DELETE", `${repo}/editors/lee`],
    ["GET", proposal],
    ["POST", `${proposal}/feedback`],
    ["PUT", `${proposal}/plan`],
    ["POST", `${proposal}/approve`],
    ["POST", `${proposal}/discard`],
    ["GET", "/api/tasks/missing/after-merge-runs"],
    ["POST", `${run}/rerun`],
    ["POST", `${run}/cancel`],
  ] as const) {
    const res = await request(method, path);
    assert.equal(res.status, 404, `${method} ${path}: ${await res.text()}`);
  }
});

test("after-merge API: only admission without required sign-in acts as the dashboard host", async (t) => {
  const { store, request, repoPath, add } = fixture(t);
  const exposed = createApp(store, { exposed: true });
  assert.equal((await call(exposed, "PUT", `${repoPath}/steps`, { body: { steps: STEPS } })).status, 401);
  const view = await json<AfterMergeView>(request("GET", repoPath));
  assert.deepEqual([view.canChange, view.canManageEditors], [true, true]);
  const saved = await json<AfterMergeView>(request("PUT", `${repoPath}/steps`, { steps: STEPS }));
  assert.deepEqual(saved.config.savedBy, HOST);
  const proposal = await json<AfterMergeProposal>(request("POST", `${repoPath}/discover`, { prompt: "Build the app" }), 201);
  assert.deepEqual(proposal.createdBy, HOST);
  await add("sam", "admin");
  await json(request("DELETE", `${repoPath}/steps`), 401);
  await json(request("GET", repoPath), 401);
});
