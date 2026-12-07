import "../src/application.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SimulatedDriver } from "@crane/agent-drivers";
import type { RunContext, RunResult } from "@crane/agent-protocol";
import type { Autonomy, Repo, Task, ValidationRun } from "@crane/contracts";
import { Store } from "@crane/storage";
import { OperatorActions } from "@crane/factory/actions";
import { Factory } from "@crane/factory/runtime";
import { landTask, type MergeRequest } from "../packages/factory/src/merge.js";
import { boundedProblems, failedCheckSummary } from "../packages/factory/src/whitespace-check.js";
import { temporaryRoot } from "./support/fixtures.js";
import { sh } from "./support/git.js";

const HOST = { kind: "host", name: "test" } as const;

process.env.CRANE_HOME = mkdtempSync(join(tmpdir(), "crane-home-"));

const WHITESPACE = /^git diff --check [0-9a-f]{40}\.\.HEAD$/;
const isWhitespace = (r: ValidationRun) => WHITESPACE.test(r.command ?? "");

/** The simulated agent, plus one file it writes with `text`. */
class WritingDriver extends SimulatedDriver {
  constructor(private text: string) {
    super(1);
  }
  override async run(ctx: RunContext): Promise<RunResult> {
    const result = await super.run(ctx);
    if (ctx.task.autonomy !== "observe") writeFileSync(join(ctx.cwd, "notes.txt"), this.text);
    return result;
  }
}

const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 1500 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), `timed out waiting for ${what}`);
};

/** Run one task to the end of its work run with `text` written by its agent. */
async function workRun(ctx: TestContext, text: string, autonomy: Autonomy, preApprove = false) {
  const root = temporaryRoot(ctx, "crane-whitespace-");
  const checkout = join(root, "checkout");
  sh(root, "init", "-q", "-b", "main", checkout);
  writeFileSync(join(checkout, "README.md"), "hi\n");
  sh(checkout, "add", "README.md");
  sh(checkout, "commit", "-q", "-m", "start");
  const store = new Store(join(root, "crane.db"));
  const actions = new OperatorActions(store);
  const repo = await actions.connectRepo(HOST,checkout, "whitespace");
  store.setRepoChecks(repo.id, ["true"]);
  const task = actions.createTask({ kind: "maintenance", title: "Fix the retries", brief: "", repoId: repo.id, autonomy });
  if (preApprove) store.setPreApproval(task.id, true);
  const factory = new Factory(store, new WritingDriver(text), { crewSize: 1, tickMs: 10 });
  const seen = new Set<string>();
  factory.start();
  try {
    await until(() => {
      const status = store.getTask(task.id)!.status;
      seen.add(status);
      return ["needs_review", "done", "failed", "merging", "merged"].includes(status);
    }, "the work run to end");
  } finally {
    await factory.stop();
  }
  ctx.after(() => store.close());
  return { store, task: store.getTask(task.id)!, seen, events: store.listEvents(task.id) };
}

test("whitespace check: a clean candidate records a passed Crane whitespace validation before the configured checks", async (ctx) => {
  const { task } = await workRun(ctx, "clean\n", "propose");
  assert.equal(task.status, "needs_review");
  const validation = task.report?.validation ?? [];
  assert.deepEqual(validation.map((r) => [isWhitespace(r) ? "whitespace" : r.command, r.status]), [["whitespace", "passed"], ["true", "passed"]]);
  const [whitespace] = validation;
  assert.equal(whitespace!.phase, "review");
  assert.equal(whitespace!.exitCode, 0);
  assert.equal(whitespace!.commit, sh(task.worktree!, "rev-parse", "HEAD"), "it checked the finalized candidate");
  assert.match(whitespace!.command!, new RegExp(sh(task.worktree!, "merge-base", "main", "HEAD")), "measured from where the branch left main");
});

test("whitespace check: trailing whitespace holds the candidate for review, named, and it doesn't merge even when pre-approved", async (ctx) => {
  const { task, seen, events } = await workRun(ctx, "fine\ntrailing   \n", "propose", true);
  assert.equal(task.status, "needs_review");
  assert.ok(!seen.has("merging") && !seen.has("merged"), "it never went to the merge queue");
  const validation = task.report?.validation ?? [];
  assert.deepEqual(statuses(validation), [["whitespace", "failed"], ["true", "passed"]], "the configured checks still run, so the operator sees everything");
  const [whitespace] = validation;
  assert.equal(whitespace!.exitCode, 2);
  assert.match(whitespace!.logs, /notes\.txt:2: trailing whitespace/);
  assert.match(whitespace!.logs, /trailing {3}/, "the offending line is shown");
  const held = events.filter((e) => e.type === "status").at(-1)!;
  assert.deepEqual(held.data?.checksFailed, ["Crane's whitespace check failed"]);
  assert.equal(held.message, "Pre-approved, but review checks didn't pass: Crane's whitespace check failed. Ready for your review");
  assert.ok(!events.some((e) => e.type === "error"), "nothing went wrong with the run itself");
});

test("whitespace check: the summary names each check that didn't pass", () => {
  const base = "a".repeat(40);
  assert.equal(failedCheckSummary({ command: `git diff --check ${base}..HEAD`, status: "blocked" }), "Crane's whitespace check gave no verdict");
  assert.equal(failedCheckSummary({ command: "npm test", status: "failed" }), "npm test failed");
  assert.equal(failedCheckSummary({ command: null, status: "unconfigured" }), "no review checks are configured");
  assert.equal(failedCheckSummary({ command: null, status: "blocked" }), "the checks changed the candidate");
});

test("whitespace check: investigate-only tasks never run it", async (ctx) => {
  const { task, events } = await workRun(ctx, "unused\n", "observe");
  assert.notEqual(task.status, "failed");
  assert.ok(!(task.report?.validation ?? []).some(isWhitespace));
  assert.ok(!events.some((e) => /git diff --check/.test(e.message)));
});

test("whitespace check: long output keeps the first lines and says how many were left out", () => {
  const lines = Array.from({ length: 50 }, (_, i) => `f.txt:${i + 1}: trailing whitespace.`).join("\n");
  const bounded = boundedProblems(lines, 40, 4000);
  assert.equal(bounded.split("\n").length, 41);
  assert.match(bounded, /\[10 more lines not shown; run the command to see them all\]$/);
  assert.ok(boundedProblems("x".repeat(10_000), 40, 100).length < 200, "a single huge line is capped too");
});

function commitFile(cwd: string, file: string, text: string, msg: string) {
  writeFileSync(join(cwd, file), text);
  sh(cwd, "add", file);
  sh(cwd, "commit", "-q", "-m", msg);
}

/** A task whose branch conflicts with main in `notes.txt`, or merges cleanly when `conflict` is false. */
function mergeSetup(ctx: TestContext, conflict = true) {
  const root = temporaryRoot(ctx, "crane-whitespace-merge-");
  const checkout = join(root, "checkout");
  sh(root, "init", "-q", "-b", "main", checkout);
  commitFile(checkout, "notes.txt", "start\n", "start");
  sh(checkout, "branch", "crane/notes-t1");
  const repo: Repo = { id: "r-x", name: "x", path: checkout, defaultBranch: "main", isFactory: false, addedAt: "" };
  const task = { id: "t-ws", title: "Edit the notes", branch: "crane/notes-t1", worktree: join(root, "wt") } as Task;
  sh(checkout, "worktree", "add", "-q", task.worktree!, task.branch!);
  commitFile(task.worktree!, conflict ? "notes.txt" : "other.txt", "task\n", "task");
  commitFile(checkout, "notes.txt", "main\n", "main");
  const runs: ValidationRun[] = [];
  const req: MergeRequest = {
    repo, task, workdir: task.worktree!, checks: ["true"],
    emit: () => {},
    recordValidation: (run) => { runs.push(run); },
    resolveConflicts: async ({ cwd }) => { writeFileSync(join(cwd, "notes.txt"), "main  \ntask\n"); },
  };
  return { checkout, req, runs, before: sh(checkout, "rev-parse", "main") };
}

const statuses = (runs: ValidationRun[]) => runs.map((r) => [isWhitespace(r) ? "whitespace" : r.command, r.status]);

test("whitespace check: a resolved merge with trailing whitespace stops the merge", async (ctx) => {
  const { checkout, req, runs, before } = mergeSetup(ctx);
  await assert.rejects(landTask(req), /whitespace check did not pass/);
  assert.deepEqual(statuses(runs), [["whitespace", "failed"], ["true", "passed"]], "the configured checks still run, for a fixer to hear about everything");
  assert.equal(runs[0]!.phase, "merge");
  assert.match(runs[0]!.logs, /notes\.txt:1: trailing whitespace/);
  assert.equal(sh(checkout, "rev-parse", "main"), before, "main didn't move");
});

test("whitespace check: the merge fixer is handed a whitespace failure and its fix is checked again", async (ctx) => {
  const { checkout, req, runs } = mergeSetup(ctx);
  const handed: string[] = [];
  const result = await landTask({ ...req, fixChecks: async ({ cwd, failures }) => {
    handed.push(...failures.map((f) => f.command));
    writeFileSync(join(cwd, "notes.txt"), "main\ntask\n");
  } });
  assert.equal(handed.length, 1);
  assert.match(handed[0]!, WHITESPACE);
  assert.deepEqual(statuses(runs), [["whitespace", "failed"], ["true", "passed"], ["whitespace", "passed"], ["true", "passed"]]);
  assert.equal(sh(checkout, "rev-parse", "main"), result.head);
});

test("whitespace check: a merge git built without an agent doesn't run it again", async (ctx) => {
  const { req, runs } = mergeSetup(ctx, false);
  await landTask({ ...req, resolveConflicts: async () => { throw new Error("no conflicts expected"); } });
  assert.deepEqual(statuses(runs), [["true", "passed"]]);
});
