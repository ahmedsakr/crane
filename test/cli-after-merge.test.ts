import "../src/application.js";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Store } from "@crane/storage";
import { OperatorActions } from "@crane/factory/actions";
import type { AfterMergeChange, AfterMergeEditor, AfterMergeRun, AfterMergeView, Report } from "@crane/contracts";
import { hostActor } from "../src/cli/context.js";
import { runCli } from "../src/cli/program.js";

const PLAN = {
  summary: "Build the site and publish its assets",
  steps: [{ command: "npm run build", purpose: "Build the site" }, { command: "npm run deploy", purpose: "Publish assets" }],
  requirements: ["Deployment profile"],
  risks: ["Replaces the published assets"],
};
const REPORT: Report = {
  summary: "Found commands",
  findings: [],
  changedFiles: [],
  afterMergePlan: PLAN,
  completion: { status: "completed", reason: "Found build and deploy scripts", evidence: "package.json" },
};

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

async function run(store: Store, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  const exit = process.exit;
  console.log = (...parts: unknown[]) => void out.push(parts.join(" "));
  console.error = (...parts: unknown[]) => void err.push(parts.join(" "));
  process.exit = ((code?: number) => { throw new Exit(code ?? 0); }) as typeof process.exit;
  let code = 0;
  try {
    await runCli(["node", "crane", ...args], store);
  } catch (err) {
    if (!(err instanceof Exit)) throw err;
    code = err.code;
  } finally {
    console.log = log;
    console.error = error;
    process.exit = exit;
  }
  return { code, out: out.join("\n").replace(/\x1b\[[0-9;]*m/g, ""), err: err.join("\n") };
}

function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const repo = store.addRepo({ name: "app", path: "/app", isFactory: true });
  const cli = (...args: string[]) => run(store, ...args);
  const steps = (...args: string[]) => cli("repos", "after-merge", repo.name, ...args);
  const readSteps = async (...args: string[]) => parse<AfterMergeView & { lastRun: AfterMergeRun | null }>(
    await steps(...args, "--json"),
  );
  return { store, repo, cli, steps, readSteps };
}

function parse<T>({ code, out, err }: Awaited<ReturnType<typeof run>>): T {
  assert.equal(code, 0, err);
  assert.equal(err, "");
  return JSON.parse(out) as T;
}

test("CLI discovers, revises, edits, approves, toggles, replaces, clears and discards after-merge steps", async (t) => {
  const { store, steps, readSteps } = setup(t);
  const initial = await readSteps();
  assert.deepEqual([initial.config.enabled, initial.config.steps, initial.proposal, initial.lastRun], [false, [], null, null]);

  const { proposal } = await readSteps("--discover", "Build and deploy", "--driver", "codex", "--model", "gpt-5-codex", "--effort", "high");
  assert.ok(proposal);
  assert.equal(proposal.status, "researching");
  assert.deepEqual(proposal.createdBy, hostActor());
  const research = store.getTask(proposal.researchTaskId)!;
  assert.deepEqual([research.autonomy, research.driver, research.model, research.effort], ["observe", "codex", "gpt-5-codex", "high"]);
  store.updateTask(research.id, { status: "done", report: REPORT });
  const ready = await steps();
  assert.equal(ready.code, 0, ready.err);
  assert.match(ready.out, /After-merge steps for app\s+Off/);
  assert.match(ready.out, /After-merge editors[\s\S]*Latest after-merge proposal\s+.*Needs review/);
  assert.match(ready.out, /npm run build\s+Build the site/);
  assert.match(ready.out, /Requires: Deployment profile\s+Risk: Replaces the published assets/);

  const feedback = (await readSteps("--feedback", "Use the production deploy command")).proposal!;
  assert.equal(feedback.id, proposal.id);
  assert.notEqual(feedback.researchTaskId, research.id);
  assert.equal(feedback.feedback[0]?.text, "Use the production deploy command");
  store.updateTask(feedback.researchTaskId, { status: "done", report: REPORT });

  const edited = (await readSteps("--edit-step", "2=PROFILE=prod npm run deploy")).proposal!;
  assert.deepEqual(edited.plan?.steps, [PLAN.steps[0], { command: "PROFILE=prod npm run deploy", purpose: "Publish assets" }]);
  const approved = await readSteps("--approve", "--no-enable");
  assert.equal(approved.proposal?.status, "saved");
  assert.equal(approved.config.enabled, false);
  assert.deepEqual(approved.config.steps, edited.plan?.steps);
  assert.deepEqual(approved.config.savedBy, hostActor());
  assert.equal((await readSteps("--on")).config.enabled, true);
  assert.equal((await readSteps("--off")).config.enabled, false);
  const manual = await readSteps("--set", "make build", "--set", "make deploy");
  assert.deepEqual(manual.config.steps.map((step) => step.command), ["make build", "make deploy"]);
  assert.equal(manual.config.enabled, false);
  assert.deepEqual((await readSteps("--clear")).config.steps, []);

  const next = (await readSteps("--discover", "Publish a preview")).proposal!;
  assert.notEqual(next.id, proposal.id);
  assert.equal((await readSteps("--discard")).proposal?.status, "discarded");
});

test("CLI grants and revokes editors and reads the repo's attributed change log", async (t) => {
  const { store, repo, cli, readSteps } = setup(t);
  const actions = new OperatorActions(store);
  await actions.addOperator(hostActor(), { username: "sam", name: "Sam", role: "admin", password: "admin password 123" });
  await actions.addOperator(hostActor(), { username: "robin", name: "Robin", role: "operator", password: "operator password 123" });
  const editors = (...args: string[]) => cli("repos", "after-merge-editors", repo.name, ...args);

  const granted = parse<AfterMergeEditor[]>(await editors("--grant", "robin", "--json"));
  assert.deepEqual(granted.map((editor) => editor.username), ["robin"]);
  assert.match((await editors()).out, /After-merge editors[\s\S]*robin · Robin/);
  assert.deepEqual((await readSteps()).editors, granted);
  assert.deepEqual(parse(await editors("--revoke", "robin", "--json")), []);

  const changes = parse<AfterMergeChange[]>(await cli("repos", "after-merge-changes", repo.name, "--json"));
  assert.deepEqual(changes.map((change) => change.action), ["revoked", "granted"]);
  for (const change of changes) assert.deepEqual(change.by, hostActor());
  assert.match((await cli("repos", "after-merge-changes", repo.name)).out, /Revoked robin[\s\S]*Granted robin/);
});

test("CLI lists, reruns and cancels runs, and show includes step statuses with logs under --events", async (t) => {
  const { store, repo, cli, steps, readSteps } = setup(t);
  const task = store.createTask({ repoId: repo.id, kind: "maintenance", title: "Change the site", brief: "", autonomy: "propose" });
  store.updateTask(task.id, { status: "merged" });
  const initial = store.afterMerge.enqueue(repo.id, task.id, "a".repeat(40), PLAN.steps);
  assert.equal(store.afterMerge.claimNext()?.id, initial.id);
  store.afterMerge.recordStep(initial.id, { command: PLAN.steps[0]!.command, status: "passed", exitCode: 0, logs: "Build output", durationMs: 1 });
  store.afterMerge.recordStep(initial.id, { command: PLAN.steps[1]!.command, status: "failed", exitCode: 2, logs: "Deploy output", durationMs: 1 });
  store.afterMerge.finish(initial.id, "failed", "Deploy failed");
  const runs = (...args: string[]) => cli("repos", "after-merge-runs", repo.name, ...args);
  assert.equal((await readSteps()).lastRun?.id, initial.id);
  assert.match((await steps()).out, new RegExp(`Latest after-merge run\\s+${initial.id} · Failed`));
  assert.deepEqual(parse<AfterMergeRun[]>(await runs("--json")).map((run) => run.id), [initial.id]);
  const other = store.addRepo({ name: "other", path: "/other" });
  assert.match((await cli("repos", "after-merge-runs", other.name, "rerun", initial.id)).err, /No after-merge run.*for other/);
  const retry = parse<AfterMergeRun>(await runs("rerun", initial.id, "--json"));
  assert.notEqual(retry.id, initial.id);
  assert.equal(retry.status, "queued");
  assert.equal(retry.commit, initial.commit);
  assert.equal(parse<AfterMergeRun>(await runs("cancel", retry.id, "--json")).status, "cancelled");

  const shown = await cli("show", task.id);
  assert.equal(shown.code, 0, shown.err);
  assert.match(shown.out, /After-merge runs[\s\S]*Cancelled[\s\S]*Passed · npm run build[\s\S]*Failed · npm run deploy · exit 2/);
  assert.doesNotMatch(shown.out, /Build output|Deploy output/);
  assert.match((await cli("show", task.id, "--events")).out, /Build output[\s\S]*Deploy output/);
  const summary = parse<{ afterMergeRuns: AfterMergeRun[] }>(await cli("show", task.id, "--json"));
  assert.deepEqual(summary.afterMergeRuns.map((run) => run.id), [retry.id, initial.id]);
  assert.ok(!("logs" in summary.afterMergeRuns[1]!.steps[0]!));
  const full = parse<{ afterMergeRuns: AfterMergeRun[] }>(await cli("show", task.id, "--json", "--events"));
  assert.equal(full.afterMergeRuns[1]?.steps[1]?.logs, "Deploy output");
});

test("CLI rejects conflicting flags and misplaced modifiers before changing after-merge settings", async (t) => {
  const { store, repo, cli, readSteps, steps } = setup(t);
  const cases: [string[], RegExp][] = [
    [["--set", "make", "--clear"], /Use only one of --set, --clear/],
    [["--on", "--off"], /Use only one of --on, --off/],
    [["--discover", "Build", "--approve"], /Use only one of --discover, --approve/],
    [["--no-enable"], /--no-enable requires --approve/],
    [["--driver", "codex"], /require --discover/],
  ];
  for (const [flags, message] of cases) {
    const refused = await steps(...flags, "--json");
    assert.equal(refused.code, 1);
    assert.equal(refused.out, "");
    assert.match(refused.err, message);
  }
  const editors = await cli("repos", "after-merge-editors", repo.name, "--grant", "sam", "--revoke", "sam");
  assert.equal(editors.code, 1);
  assert.match(editors.err, /Use only one of --grant, --revoke/);
  assert.equal((await readSteps()).proposal, null);
  assert.deepEqual(store.afterMerge.changes(repo.id, 100), []);
});
