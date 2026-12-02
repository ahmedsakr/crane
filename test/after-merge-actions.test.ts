import "../src/application.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { AfterMergePlan, EventActor, Report } from "@crane/contracts";
import { Store } from "@crane/storage";
import { AccessError, OperatorActions } from "@crane/factory/actions";
import { NOTHING_TO_ENABLE, NOT_IN_REVIEW, STALE_PROPOSAL } from "../packages/factory/src/actions/after-merge.js";

const HOST: EventActor = { kind: "host", name: "ahmed" };
const AT = Date.parse("2026-12-01T12:00:00.000Z");
const PLAN: AfterMergePlan = {
  summary: "Build then deploy",
  steps: [{ command: "npm run build", purpose: "Build" }, { command: "aws s3 sync dist s3://shop", purpose: "Deploy" }],
  requirements: ["AWS_PROFILE"], risks: ["Overwrites the live site"],
};
const REPORT: Report = { summary: "Found the commands", findings: [], changedFiles: [], afterMergePlan: PLAN,
  completion: { status: "completed", reason: "Found build and deploy", evidence: "package.json" } };
const MANUAL = [{ command: "make deploy", purpose: "Deploy" }];

type Operator = EventActor & { kind: "operator" };

/** An in-memory factory with one repo, an admin, a granted editor (alex) and an ungranted operator (blake). */
async function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const actions = new OperatorActions(store, () => AT);
  const repo = store.addRepo({ path: "/shop" });
  const add = async (username: string, role: "admin" | "operator"): Promise<Operator> => {
    const p = await actions.addOperator(HOST, { username, name: username, role, password: `${username} password!!` });
    return { kind: "operator", id: p.id, name: p.name };
  };
  const [admin, alex, blake] = [await add("sam", "admin"), await add("alex", "operator"), await add("blake", "operator")];
  actions.afterMerge.grantEditor(admin, repo.id, "alex");
  const am = actions.afterMerge;
  /** Finish a proposal's current research with a completed plan, and read it back as reviewed. */
  const finishResearch = (proposalId: string) => {
    store.updateTask(store.afterMerge.get(proposalId)!.researchTaskId, { status: "done", report: REPORT });
    return store.afterMerge.get(proposalId)!;
  };
  const changes = () => store.afterMerge.changes(repo.id, 100).reverse().map(({ by, action }) => ({ by: by?.name ?? null, action }));
  return { store, actions, am, repo, admin, alex, blake, finishResearch, changes };
}

/** Everything a refused change could have touched. */
function state(store: Store, repoId: string) {
  return JSON.stringify({
    config: store.afterMerge.config(repoId),
    proposal: store.afterMerge.latestForRepo(repoId),
    changes: store.afterMerge.changes(repoId, 100),
    runs: store.afterMerge.listForRepo(repoId, 100),
    tasks: store.listTasks({ limit: 1000 }).length,
  });
}

const refused = (status: number) => (err: unknown) => err instanceof AccessError && err.status === status;

test("after-merge actions: discover, feedback, edit, approve, turn off, set by hand and clear", async (t) => {
  const { store, am, repo, admin, alex, blake, finishResearch, changes } = await setup(t);
  const started = am.discover(blake, repo.id, "  Build and deploy with the aws cli  ", { driver: "simulated" });
  assert.equal(started.status, "researching");
  assert.equal(started.prompt, "Build and deploy with the aws cli");
  assert.deepEqual(started.createdBy, { kind: "operator", id: blake.id, name: "blake" });
  const first = store.getTask(started.researchTaskId)!;
  assert.equal(first.autonomy, "observe");
  assert.equal(first.driver, "simulated");
  const startEvent = store.listEvents(first.id).find((e) => e.type === "operator")!;
  assert.equal(startEvent.message, "Started after-merge discovery");
  assert.deepEqual(startEvent.data?.actor, { kind: "operator", id: blake.id, name: "blake" });

  const reviewed = finishResearch(started.id);
  assert.equal(reviewed.status, "needs_review");
  const revised = am.sendFeedback(blake, started.id, reviewed.revision, " Use the prod profile ");
  assert.equal(revised.status, "researching");
  assert.notEqual(revised.researchTaskId, first.id);
  assert.deepEqual(revised.feedback.map((f) => [f.text, f.by?.name]), [["Use the prod profile", "blake"]]);
  const second = store.getTask(revised.researchTaskId)!;
  assert.equal(second.driver, "simulated", "feedback keeps the research agent");
  assert.match(second.brief, /Previous plan[\s\S]*aws s3 sync[\s\S]*New operator feedback:\nUse the prod profile/);
  assert.ok(store.listEvents(second.id).some((e) => e.message === "Sent after-merge feedback" && e.data?.actor));

  const ready = finishResearch(started.id);
  const edited = am.editPlan(alex, started.id, ready.revision, [{ command: "npm run build", purpose: "Build" }]);
  assert.equal(edited.plan!.summary, PLAN.summary, "editing keeps the summary, requirements and risks");
  assert.deepEqual(edited.plan!.steps, [{ command: "npm run build", purpose: "Build" }]);

  const view = am.approve(admin, started.id, edited.revision);
  assert.deepEqual(view.config, { repoId: repo.id, enabled: true, prompt: "Build and deploy with the aws cli",
    steps: edited.plan!.steps, savedAt: new Date(AT).toISOString(), savedBy: { kind: "operator", id: admin.id, name: "sam" } });
  assert.equal(view.proposal!.status, "saved");
  assert.ok(store.listEvents(second.id).some((e) => e.message === "Approved after-merge steps"));

  am.setEnabled(alex, repo.id, false);
  am.setEnabled(alex, repo.id, false);
  assert.equal(am.setSteps(HOST, repo.id, MANUAL).config.enabled, false, "saving by hand leaves whether steps run alone");
  assert.equal(am.setEnabled(HOST, repo.id, true).config.enabled, true);
  const cleared = am.clear(alex, repo.id);
  assert.deepEqual([cleared.config.enabled, cleared.config.steps, cleared.config.prompt], [false, [], null]);
  am.clear(alex, repo.id);
  assert.throws(() => am.setEnabled(admin, repo.id, true), new RegExp(NOTHING_TO_ENABLE));

  assert.deepEqual(changes(), [
    { by: "sam", action: "granted" },
    { by: "alex", action: "edited" },
    { by: "sam", action: "saved" },
    { by: "alex", action: "disabled" },
    { by: "ahmed", action: "saved" },
    { by: "ahmed", action: "enabled" },
    { by: "alex", action: "cleared" },
  ], "every change names who made it, and a no-op logs nothing");
});

test("after-merge actions: approving outside review or at a stale revision changes nothing", async (t) => {
  const { store, am, repo, admin, blake, finishResearch } = await setup(t);
  const proposal = am.discover(blake, repo.id, "Deploy");
  const before = state(store, repo.id);
  assert.throws(() => am.approve(admin, proposal.id, proposal.revision), new RegExp(NOT_IN_REVIEW), "still researching");
  assert.equal(state(store, repo.id), before);

  const ready = finishResearch(proposal.id);
  const reviewing = state(store, repo.id);
  for (const stale of [proposal.revision, ready.revision + 1, String(ready.revision), undefined]) {
    assert.throws(() => am.approve(admin, proposal.id, stale), new RegExp(STALE_PROPOSAL));
    assert.throws(() => am.editPlan(admin, proposal.id, stale, MANUAL), /changed/);
    assert.throws(() => am.sendFeedback(blake, proposal.id, stale, "More"), new RegExp(STALE_PROPOSAL));
  }
  assert.equal(state(store, repo.id), reviewing, "no research task, proposal, config or log entry was written");

  store.updateTask(ready.researchTaskId, { status: "failed" });
  const blocked = am.discover(blake, repo.id, "Deploy again");
  store.updateTask(blocked.researchTaskId, { status: "failed" });
  const failed = store.afterMerge.get(blocked.id)!;
  assert.equal(failed.status, "blocked");
  assert.throws(() => am.approve(admin, failed.id, failed.revision), new RegExp(NOT_IN_REVIEW));

  am.approve(admin, proposal.id, ready.revision, { enable: false });
  assert.equal(store.afterMerge.get(proposal.id)!.status, "saved");
  const saved = state(store, repo.id);
  assert.throws(() => am.approve(admin, proposal.id, ready.revision + 1), new RegExp(NOT_IN_REVIEW), "a saved proposal can't be approved again");
  assert.throws(() => am.discard(admin, proposal.id), /has ended/);
  assert.equal(state(store, repo.id), saved);
});

test("after-merge actions: bad input is refused before anything changes", async (t) => {
  const { store, am, repo, admin, blake, finishResearch } = await setup(t);
  const before = state(store, repo.id);
  for (const prompt of ["", "   ", "x".repeat(4001), 42, null]) {
    assert.throws(() => am.discover(blake, repo.id, prompt), /Describe what should happen after each merge in 1 to 4000 characters/);
  }
  assert.throws(() => am.discover(blake, repo.id, "Deploy", { driver: "nope" }));
  assert.throws(() => am.discover(blake, "r-missing", "Deploy"), /No repo r-missing/);
  assert.throws(() => am.discover(null, repo.id, "Deploy"), refused(401));
  assert.throws(() => am.setSteps(admin, repo.id, []), /1 to 20 steps/);
  assert.throws(() => am.setSteps(admin, repo.id, [{ command: "a\u0007", purpose: "" }]), /control characters/);
  assert.throws(() => am.setSteps(admin, repo.id, "npm run build"), /1 to 20 steps/);
  assert.throws(() => am.setEnabled(admin, repo.id, "yes"), /must be true or false/);
  assert.throws(() => am.setSteps(admin, "r-missing", MANUAL), /No repo r-missing/);
  assert.throws(() => am.rerun(admin, "am-missing"), /No after-merge run am-missing/);
  assert.throws(() => am.cancel(admin, "am-missing"), /No after-merge run am-missing/);
  assert.throws(() => am.discard(admin, "p-missing"), /No after-merge proposal p-missing/);
  assert.equal(state(store, repo.id), before);

  const ready = finishResearch(am.discover(blake, repo.id, "Deploy").id);
  const reviewing = state(store, repo.id);
  assert.throws(() => am.sendFeedback(blake, ready.id, ready.revision, " "), /Give feedback in 1 to 4000 characters/);
  assert.throws(() => am.editPlan(admin, ready.id, ready.revision, [{ command: " ", purpose: "" }]), /Step 1 command/);
  assert.throws(() => am.approve(admin, ready.id, ready.revision, { steps: [] }), /1 to 20 steps/);
  assert.throws(() => am.approve(admin, ready.id, ready.revision, { enable: "on" }), /must be true or false/);
  assert.equal(state(store, repo.id), reviewing);
  const view = am.approve(admin, ready.id, ready.revision, { steps: MANUAL });
  assert.deepEqual(view.config.steps, MANUAL, "an editor may change the steps while approving");
});

test("after-merge actions: an ungranted operator can discover and follow up on their own proposal only", async (t) => {
  const { store, am, repo, admin, alex, blake, finishResearch } = await setup(t);
  am.setSteps(admin, repo.id, MANUAL);
  const commit = "a".repeat(40);
  const run = store.afterMerge.enqueue(repo.id, am.discover(admin, repo.id, "Seed").researchTaskId, commit, MANUAL);
  const theirs = finishResearch(am.discover(alex, repo.id, "Deploy").id);
  const before = state(store, repo.id);
  const denied: [string, () => unknown][] = [
    ["approve", () => am.approve(blake, theirs.id, theirs.revision)],
    ["edit", () => am.editPlan(blake, theirs.id, theirs.revision, MANUAL)],
    ["feedback on another's proposal", () => am.sendFeedback(blake, theirs.id, theirs.revision, "No")],
    ["discard another's proposal", () => am.discard(blake, theirs.id)],
    ["set", () => am.setSteps(blake, repo.id, MANUAL)],
    ["clear", () => am.clear(blake, repo.id)],
    ["enable", () => am.setEnabled(blake, repo.id, true)],
    ["disable", () => am.setEnabled(blake, repo.id, false)],
    ["cancel", () => am.cancel(blake, run.id)],
    ["rerun", () => am.rerun(blake, run.id)],
    ["grant", () => am.grantEditor(blake, repo.id, "blake")],
    ["revoke", () => am.revokeEditor(blake, repo.id, "alex")],
    ["anonymous set", () => am.setSteps(null, repo.id, MANUAL)],
    ["anonymous grant", () => am.grantEditor(null, repo.id, "blake")],
  ];
  for (const [name, attempt] of denied) {
    assert.throws(attempt, refused(403), name);
    assert.equal(state(store, repo.id), before, `${name} changed nothing`);
  }

  const own = finishResearch(am.discover(blake, repo.id, "Deploy my way").id);
  const revised = am.sendFeedback(blake, own.id, own.revision, "Use make");
  const ownReady = finishResearch(revised.id);
  assert.throws(() => am.approve(blake, own.id, ownReady.revision), refused(403), "starting a proposal doesn't let you save it");
  assert.throws(() => am.editPlan(blake, own.id, ownReady.revision, MANUAL), refused(403));
  assert.equal(am.discard(blake, own.id).status, "discarded");
  assert.ok(am.view(blake, repo.id).canChange === false && am.view(alex, repo.id).canChange === true);
});

test("after-merge actions: editors cancel queued runs and rerun finished ones, and both are logged", async (t) => {
  const { store, am, repo, alex, changes } = await setup(t);
  const task = store.createTask({ kind: "repo_feature", title: "Merged work", brief: "", repoId: repo.id, autonomy: "act" });
  const run = store.afterMerge.enqueue(repo.id, task.id, "b".repeat(40), MANUAL);
  assert.throws(() => am.rerun(alex, run.id), /already queued/);
  assert.equal(am.cancel(alex, run.id).status, "cancelled");
  assert.throws(() => am.cancel(alex, run.id), /Only a queued after-merge run can be cancelled/);
  const again = am.rerun(alex, run.id);
  assert.equal(again.status, "queued");
  assert.notEqual(again.id, run.id);
  assert.deepEqual(store.afterMerge.claimNext()!.plannedSteps, MANUAL, "a rerun uses the steps that run planned");
  assert.throws(() => am.cancel(alex, again.id), /is running/);
  const log = store.afterMerge.changes(repo.id, 2);
  assert.match(log[0]!.detail, new RegExp(`Reran ${run.id} for bbbbbbbbbbbb as ${again.id}`));
  assert.deepEqual(changes().slice(-2), [{ by: "alex", action: "cancelled" }, { by: "alex", action: "rerun" }]);
});

test("after-merge actions: admins grant and revoke editors through actions.afterMerge", async (t) => {
  const { am, repo, admin, blake } = await setup(t);
  assert.deepEqual(am.grantEditor(admin, repo.id, "blake").map((e) => e.username), ["alex", "blake"]);
  am.setSteps(blake, repo.id, MANUAL);
  assert.deepEqual(am.revokeEditor(HOST, repo.id, "blake").map((e) => e.username), ["alex"]);
  assert.throws(() => am.clear(blake, repo.id), refused(403), "revoking takes effect on the next request");
});
