import "../src/application.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fakeClaude, fakeCodex } from "./support/fake-agents.js";
import { sh } from "./support/git.js";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "@crane/storage";
import { OperatorActions } from "@crane/factory/actions";
import { Factory } from "@crane/factory/runtime";
import { resolveDefaultDriver } from "@crane/factory/runtime";
import { ClaudeCodeDriver, CodexDriver, SimulatedDriver } from "@crane/agent-drivers";
import { codexArgs, unwrapShell, usageFromTurn } from "../packages/agent-drivers/src/codex.js";
import { cliAnswers } from "../packages/agent-drivers/src/cli.js";
import { AgentRunError, parseReport, type AgentDriver, type ResolveConflictsJob, type RunContext, type RunResult } from "@crane/agent-protocol";
import { completionReviewReason, type CommandEvidence, type RunUsage, type Task } from "@crane/contracts";
import { resumePrompt, systemPrompt } from "../packages/agent-drivers/src/prompts.js";

const HOST = { kind: "host", name: "test" } as const;

process.env.CRANE_HOME = mkdtempSync(join(tmpdir(), "crane-home-"));

const calls = (log: string) =>
  readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { args: string[]; stdin: string });

function ctxFor(task: Partial<Task>, extra: Partial<RunContext> = {}) {
  const notes: string[] = [];
  const tools: string[] = [];
  const sessions: string[] = [];
  const usage: RunUsage[] = [];
  const ctx: RunContext = {
    task: {
      id: "t-x", kind: "maintenance", title: "X", brief: "Do the thing", autonomy: "observe", report: null,
      prerequisites: [], prerequisitesWaivedAt: null, acceptance: [], acceptanceChecks: [], lookouts: [], ...task,
    } as Task,
    repo: null,
    cwd: tmpdir(),
    signal: new AbortController().signal,
    emit: (type, m) => void (type === "tool" ? tools : notes).push(m),
    onSession: (id) => void sessions.push(id),
    onUsage: (u) => void usage.push(u),
    ...extra,
  };
  return { ctx, notes, tools, sessions, usage };
}

test("prompts: file-edit guidance reaches fresh and conflict sessions; a resumed session already has it", () => {
  const { ctx } = ctxFor({ autonomy: "propose" });
  const prompts = [
    systemPrompt(ctx.task, null),
    systemPrompt(ctx.task, null, { kind: "resolve_conflicts", base: "origin/main", files: ["a.ts"] }),
  ];
  for (const prompt of prompts) {
    assert.match(prompt, /use your native file-editing tools/);
    assert.match(prompt, /Avoid shell heredocs/);
    assert.match(prompt, /a denied command is still subject to the blocked-command instructions/);
  }
  assert.match(systemPrompt(ctxFor({ autonomy: "observe" }).ctx.task, null), /Do not modify, create, or delete files/);
});

test("prompts: a resumed session gets only what changed, not the standing briefs it already holds", () => {
  const { ctx } = ctxFor({ autonomy: "propose" });
  const siblingTasks = [{ id: "t-other", title: "Other", status: "queued" as const, branch: null, hasCommits: null }];
  const prompt = resumePrompt({ task: ctx.task, siblingTasks });
  for (const standing of [
    /Some commands are not allowed/, /Most commands are allowed/, /Report validation/, /check-handle|run <name> --/,
    /native file-editing tools/, /If you built or changed UI/, /Other recent tasks in this repository/,
  ]) assert.doesNotMatch(prompt, standing);
  assert.match(prompt, /earlier instructions still apply, including that refusals are final/);
  assert.match(prompt, /Only re-run a command if it was not denied and repeating it is safe/);
  assert.match(prompt, /## Current visual-decision context/);
  assert.match(prompt, /end your final message with the `crane-report` block/);
});

test("prompts: a write run relies on the check handle and Crane's whitespace check, and keeps the safety rules", () => {
  const { ctx } = ctxFor({ autonomy: "act" });
  const handle = "node '/x/check-handle.js'";
  const prompt = systemPrompt(ctx.task, null, undefined, { commandAccess: "most", checkHandle: handle });
  assert.doesNotMatch(prompt, /git diff --check/);
  assert.doesNotMatch(prompt, /pipeline/);
  assert.match(prompt, /Report validation from the handle's recorded outcomes/);
  assert.match(prompt, /A guard refusal is final for this run/);
  assert.match(prompt, /Never push, and never touch the default branch/);
  const propose = systemPrompt({ ...ctx.task, autonomy: "propose" }, null, undefined, { commandAccess: "most", checkHandle: handle });
  assert.match(propose, /edits cannot affect the operator's checkout/);
  const codex = systemPrompt(ctx.task, null, undefined, { agentCommits: false, sandboxed: true });
  assert.doesNotMatch(codex, /git diff --check/);
  assert.match(codex, /Only a check's own process exit status shows that it passed/);
});

test("prompts: investigate-only report instructions leave out change fields, and such reports still parse", () => {
  const schemaOf = (prompt: string) => JSON.parse(prompt.split("```crane-report\n\n")[1]!.split("\n\n```")[0]!);
  const observe = { ...ctxFor({ autonomy: "observe" }).ctx.task, acceptance: ["It holds"] };
  const readOnly = schemaOf(systemPrompt(observe, null));
  for (const field of ["changedFiles", "visualReview", "screenshots"]) assert.ok(!(field in readOnly), field);
  assert.deepEqual(Object.keys(readOnly), ["summary", "completion", "findings", "acceptance"]);
  const write = schemaOf(systemPrompt(ctxFor({ autonomy: "propose" }).ctx.task, null));
  for (const field of ["changedFiles", "visualReview", "screenshots"]) assert.ok(field in write, field);
  const conflict = schemaOf(systemPrompt(observe, null, { kind: "resolve_conflicts", base: "main", files: ["a.ts"] }));
  assert.ok("changedFiles" in conflict, "merge jobs edit files even for investigate-only tasks");
  assert.doesNotMatch(systemPrompt(observe, null), /^ {2}"summary"/m, "the schema is printed without indentation");

  const finalText = "Done.\n\n```crane-report\n" + JSON.stringify({
    summary: "Looked", completion: { status: "completed", reason: "Answered", evidence: "src/a.ts" },
    findings: [{ title: "F", detail: "D", impact: "low", effort: "small" }],
    acceptance: [{ criterion: "It holds", met: true, evidence: "Read it" }],
  }) + "\n```";
  const report = parseReport(finalText);
  assert.deepEqual(report.changedFiles, []);
  assert.equal(report.visualReview, undefined);
  assert.equal(report.screenshots, undefined);
  assert.equal(report.completion?.status, "completed");
  assert.equal(report.acceptance?.[0]?.met, true);
  assert.equal(completionReviewReason({ autonomy: "observe", report }), null);
});

test("prompts: the conflict-marker refusal rule is said once per prompt", () => {
  const { ctx } = ctxFor({ autonomy: "propose" });
  const job = { kind: "resolve_conflicts", base: "origin/main", files: ["a.ts"] } satisfies ResolveConflictsJob;
  for (const opts of [{}, { commandAccess: "most" as const }, { commandAccess: "auto" as const }, { sandboxed: true }]) {
    const prompt = systemPrompt(ctx.task, null, job, opts);
    assert.equal(prompt.match(/conflict-marker scan/g)?.length, 1, JSON.stringify(opts));
    assert.match(prompt, /Crane checks for markers itself/);
  }
});

test("prompts: a conflict in dependency files makes installing from the resolution a prerequisite for validation", () => {
  const { ctx } = ctxFor({ autonomy: "propose" });
  const plain = systemPrompt(ctx.task, null, { kind: "resolve_conflicts", base: "origin/main", files: ["a.ts"] });
  assert.doesNotMatch(plain, /didn't install dependencies/);
  const deferred = systemPrompt(ctx.task, null, {
    kind: "resolve_conflicts",
    base: "origin/main",
    files: ["a.ts", "package.json", "package-lock.json"],
    deferredDependencies: ["package.json", "package-lock.json"],
  });
  assert.match(deferred, /`package\.json`, `package-lock\.json` are among the conflicts, so Crane didn't install dependencies/);
  assert.match(deferred, /Resolve those files first\. Then, before running anything that needs installed packages/);
  assert.match(deferred, /npm ci --no-audit --no-fund/);
  assert.match(deferred, /don't treat checks run against the old dependencies as validation/);
});

test("prompts: fresh and conflict sessions preserve refusals and validation gaps", () => {
  const { ctx } = ctxFor({ autonomy: "propose" });
  for (const agentCommits of [true, false]) {
    const prompts = [
      systemPrompt(ctx.task, null, undefined, { agentCommits }),
      systemPrompt(ctx.task, null, { kind: "resolve_conflicts", base: "origin/main", files: ["a.ts"] }, { agentCommits }),
      systemPrompt(ctx.task, null, undefined, { agentCommits, checkHandle: "node '/x/check-handle.js'" }),
    ];
    for (const prompt of prompts) {
      assert.match(prompt, /Do not retry the blocked operation through a script, node, Python/);
      assert.match(prompt, /do not guess which part was denied or repackage it/);
      assert.match(prompt, /check remains incomplete in your final report/);
      assert.match(prompt, /Include the blocked command's purpose and any remaining validation/);
    }
  }
  assert.match(resumePrompt(), /Only re-run a command if it was not denied and repeating it is safe/);
});

test("prompts: a sandboxed agent is told which checks its sandbox refuses, and to report them, not work around them", () => {
  const { ctx } = ctxFor({ autonomy: "propose" });
  const conflict = { kind: "resolve_conflicts", base: "origin/main", files: ["a.ts"] } satisfies ResolveConflictsJob;
  for (const prompt of [
    systemPrompt(ctx.task, null, undefined, { agentCommits: false, sandboxed: true }),
    systemPrompt(ctx.task, null, conflict, { agentCommits: false, sandboxed: true }),
    systemPrompt(ctxFor({ autonomy: "observe" }).ctx.task, null, undefined, { sandboxed: true }),
  ]) {
    assert.match(prompt, /listening on a port, even on localhost/);
    assert.match(prompt, /`spawnSync` or `execFileSync` with default stdio/);
    assert.match(prompt, /don't change tests, scripts, or code to get around the sandbox/);
    assert.match(prompt, /list the blocked check in your report as not run, with its error/);
  }
  for (const prompt of [systemPrompt(ctx.task, null), systemPrompt(ctx.task, null, conflict)]) {
    assert.doesNotMatch(prompt, /Your sandbox has no network/, "Claude Code isn't in that sandbox");
  }
});

test("prompts: an agent is told which checks Crane runs after it, so a blocked one isn't raised as a finding", () => {
  const { ctx } = ctxFor({ autonomy: "propose" });
  const conflict = { kind: "resolve_conflicts", base: "origin/main", files: ["a.ts"] } satisfies ResolveConflictsJob;
  const checks = ["npm run typecheck", "npm test"];
  for (const sandboxed of [true, false]) {
    for (const prompt of [
      systemPrompt(ctx.task, null, undefined, { agentCommits: !sandboxed, sandboxed, checks }),
      systemPrompt(ctx.task, null, conflict, { agentCommits: !sandboxed, sandboxed, checks }),
    ]) {
      assert.match(prompt, /After you finish, Crane runs these checks itself/);
      assert.ok(prompt.includes("`npm run typecheck`, `npm test`"), prompt);
      assert.match(prompt, /left to Crane's check, rather than raising a finding about it or calling your validation incomplete/);
      assert.equal(/outside your sandbox/.test(prompt), sandboxed, "only a sandboxed agent hears about its sandbox");
      // It qualifies the general validation rule, so it comes after it.
      assert.ok(prompt.indexOf("After you finish, Crane runs") > prompt.indexOf("Report validation accurately"));
      // The sandbox guidance stays as it is.
      assert.equal(/list the blocked check in your report as not run/.test(prompt), sandboxed);
    }
  }
  for (const prompt of [
    systemPrompt(ctx.task, null),
    systemPrompt(ctx.task, null, undefined, { sandboxed: true, checks: [] }),
    systemPrompt(ctx.task, null, conflict, { sandboxed: true }),
  ]) {
    assert.doesNotMatch(prompt, /Crane runs these checks/, "no checks configured, nothing promised");
  }
});

test("codex: runs exec in a read-only sandbox to investigate, and turns its events into the task's", async () => {
  const { bin, log } = fakeCodex("ok");
  const { ctx, notes, tools, sessions, usage } = ctxFor({ autonomy: "observe" });
  const commands: CommandEvidence[] = [];
  const emit = ctx.emit;
  ctx.emit = (type, message, data) => {
    emit(type, message, data);
    if (data?.command) commands.push(data.command as CommandEvidence);
  };
  const r = await new CodexDriver(bin).run(ctx);

  const [call] = calls(log);
  const at = (flag: string) => call!.args[call!.args.indexOf(flag) + 1];
  assert.equal(call!.args[0], "exec");
  assert.ok(call!.args.includes("--json"));
  assert.equal(at("--sandbox"), "read-only");
  assert.equal(at("--cd"), tmpdir());
  assert.equal(call!.args.at(-1), "-", "the prompt comes on stdin");
  assert.ok(call!.stdin.includes("investigate-only mode"), "Crane's brief leads the prompt");
  assert.ok(call!.stdin.includes("# X\n\nDo the thing"), "then the task itself");

  assert.deepEqual(sessions, ["thread-1"]);
  assert.equal(commands.length, 2);
  assert.equal(commands[0]!.commandId, commands[1]!.commandId);
  assert.deepEqual(commands.map((c) => [c.itemId, c.sessionId, c.status, c.exitCode]), [
    ["i1", "thread-1", "running", null], ["i1", "thread-1", "completed", 0],
  ]);
  assert.deepEqual(tools, ["Started npm test", "Command completed npm test (exit 0)", "Edited src/a.ts", "Wrote src/b.ts"]);
  assert.ok(notes.includes("Fixed it."), notes.join("\n"));
  assert.ok(!notes.some((n) => n.includes("crane-report")), "the report block isn't narrated");
  assert.equal(r.report.summary, "Codex did it");
  assert.equal(r.report.findings[0]?.impact, "high");
  assert.deepEqual(usage, [
    { costUsd: 0, costStatus: "unknown", inputTokens: 400, outputTokens: 50, cacheReadTokens: 600, cacheWriteTokens: 0, turns: 1, model: null },
  ]);
});

test("codex: work that changes code gets a workspace sandbox with no network, and is told Crane commits", async () => {
  const { bin, log } = fakeCodex("ok");
  await new CodexDriver(bin, "gpt-test").run(ctxFor({ autonomy: "propose" }, { checks: ["npm test"] }).ctx);
  const [call] = calls(log);
  const at = (flag: string) => call!.args[call!.args.indexOf(flag) + 1];
  assert.equal(at("--sandbox"), "workspace-write");
  assert.equal(at("--model"), "gpt-test");
  assert.ok(call!.args.includes("sandbox_workspace_write.network_access=false"), "it can't push");
  assert.ok(call!.args.includes("sandbox_workspace_write.writable_roots=[]"), "nothing outside its worktree");
  assert.ok(call!.stdin.includes("Crane commits them"), call!.stdin);
  assert.ok(!call!.stdin.includes("Commit your work"));
  assert.ok(call!.stdin.includes("Your sandbox has no network"), "it knows which checks will be refused");
  assert.ok(call!.stdin.includes("Crane runs these checks itself, outside your sandbox"), "and which ones Crane runs for it");
  assert.ok(call!.stdin.includes("`npm test`"));
});

test("codex: the operator's model and effort win over its env model, and leave the sandbox alone", async () => {
  const { bin, log } = fakeCodex("ok");
  const { ctx, notes } = ctxFor({ autonomy: "propose" }, { model: "gpt-chosen", effort: "high" });
  await new CodexDriver(bin, "gpt-env").run(ctx);
  const [call] = calls(log);
  assert.equal(call!.args[call!.args.indexOf("--model") + 1], "gpt-chosen");
  assert.ok(call!.args.includes('model_reasoning_effort="high"'), call!.args.join(" "));
  assert.equal(call!.args[call!.args.indexOf("--sandbox") + 1], "workspace-write");
  assert.ok(call!.args.includes("sandbox_workspace_write.network_access=false"));
  assert.ok(notes.includes("Agent session started on Codex (gpt-chosen, high effort)"), notes.join("\n"));
  // Nothing but a bare word reaches the TOML override.
  assert.ok(!codexArgs({ cwd: "/w", readOnly: true, effort: 'high"\nsandbox_mode="danger-full-access' }).some((a) => a.includes("reasoning")));
});

test("codex: resolving conflicts can edit files even on an investigate-only task", () => {
  const args = codexArgs({ cwd: "/w", readOnly: false, resume: "s-1" });
  assert.equal(args[args.indexOf("--sandbox") + 1], "workspace-write");
  assert.deepEqual(args.slice(-3), ["resume", "s-1", "-"]);
});

test("codex: resumes its session, and starts fresh if the old one can't be loaded", async () => {
  const { bin, log } = fakeCodex("lost-session");
  const { ctx, notes, sessions } = ctxFor({ autonomy: "propose" }, { resumeSession: "old-thread" });
  const r = await new CodexDriver(bin).run(ctx);
  const [first, second] = calls(log);
  assert.deepEqual(first!.args.slice(-3), ["resume", "old-thread", "-"]);
  assert.ok(first!.stdin.includes("Crane restarted"), "a resume is told what happened");
  assert.ok(!second!.args.includes("resume"), "the second try is a fresh session");
  assert.ok(notes.some((n) => /Couldn't pick up the agent's earlier session/.test(n)));
  assert.deepEqual(sessions, ["thread-1"]);
  assert.equal(r.report.summary, "Codex did it");
});

test("codex: a failed turn fails the run with Codex's reason", async () => {
  const { bin } = fakeCodex("turn-failed");
  const err = await new CodexDriver(bin).run(ctxFor({}).ctx).catch((e) => e);
  assert.ok(err instanceof AgentRunError, "retries check instanceof, so every driver fails with this class");
  assert.match(err.message, /usage limit/);
  assert.ok(!err.transient, "a plan's usage limit resets hours later, so trying again won't help");
});

test("codex: an overloaded API is a transient failure that keeps its session", async () => {
  const { bin } = fakeCodex("overloaded");
  const err = await new CodexDriver(bin).run(ctxFor({}).ctx).catch((e) => e);
  assert.ok(err instanceof AgentRunError);
  assert.ok(err.transient);
  assert.equal(err.sessionId, "thread-1");
});

test("codex: a run stopped by its signal is a plain failure, keeping its session", async () => {
  const { bin } = fakeCodex("ok");
  const ac = new AbortController();
  const { ctx } = ctxFor({}, { signal: ac.signal, resumeSession: "thread-0" });
  const running = new CodexDriver(bin).run(ctx).catch((e) => e);
  ac.abort();
  const err = await running;
  assert.ok(err instanceof AgentRunError);
  assert.ok(!err.transient);
  assert.equal(err.sessionId, "thread-0");
});

test("drivers: a signal that aborted before the run starts never spawns the agent", async () => {
  // Its abort event has already fired, so an agent spawned now could never be stopped.
  const aborted = AbortSignal.abort();
  const codex = fakeCodex("ok");
  const claude = fakeClaude([{ type: "result", subtype: "success", result: "Done." }]);
  for (const [driver, ran] of [
    [new CodexDriver(codex.bin), () => existsSync(codex.log)],
    [new ClaudeCodeDriver(claude.bin), () => { try { return !!claude.args(); } catch { return false; } }],
  ] as const) {
    const { ctx } = ctxFor({}, { signal: aborted, resumeSession: "session-0" });
    const err = await driver.run(ctx).catch((e) => e);
    assert.ok(err instanceof AgentRunError, driver.name);
    assert.ok(!err.transient, driver.name);
    assert.equal(err.sessionId, "session-0", driver.name);
    assert.equal(ran(), false, `${driver.name} was spawned`);
  }
});

test("codex: a message of an unexpected shape costs that message, not the factory", async () => {
  const { bin } = fakeCodex("malformed");
  const { ctx, notes, sessions } = ctxFor({});
  const r = await new CodexDriver(bin).run(ctx);
  assert.equal(r.report.summary, "Codex did it", "the messages after it still count");
  assert.deepEqual(sessions, ["thread-1"]);
  assert.equal(notes.filter((n) => /couldn't read/.test(n)).length, 1, "the feed hears about it once");
});

test("claude code: a message of an unexpected shape costs that message, not the factory", async () => {
  const report = "Done.\n\n```crane-report\n" + JSON.stringify({ summary: "All good", findings: [], changedFiles: [] }) + "\n```";
  const { bin } = fakeClaude([
    null, 42, "text", [],
    { type: "assistant", message: { content: [null] } },
    { type: "assistant", message: { content: [{ type: "text", text: 7 }] } },
    { type: "system", subtype: "init", session_id: "s-1", model: "fake" },
    { type: "result", subtype: "success", result: report },
  ] as object[]);
  const { ctx, notes, sessions } = ctxFor({});
  const r = await new ClaudeCodeDriver(bin).run(ctx);
  assert.equal(r.report.summary, "All good", "the messages after it still count");
  assert.deepEqual(sessions, ["s-1"]);
  assert.equal(notes.filter((n) => /couldn't read/.test(n)).length, 1, "the feed hears about it once");
});

test("drivers: a CLI that never answers its version check counts as unavailable", async () => {
  const bin = join(mkdtempSync(join(tmpdir(), "crane-hung-cli-")), "hung");
  // Ignores SIGTERM, as a stuck process may.
  writeFileSync(bin, "#!/bin/sh\ntrap '' TERM\nexec sleep 30\n");
  chmodSync(bin, 0o755);
  const started = Date.now();
  assert.equal(await cliAnswers(bin, 100), false);
  assert.ok(Date.now() - started < 5000, "it doesn't wait for the CLI to finish");
});

test("codex: sums estimated cost across completed turns", async () => {
  const { bin } = fakeCodex("multi-turn");
  const { ctx, usage } = ctxFor({}, { model: "gpt-5.3-codex" });
  await new CodexDriver(bin).run(ctx);
  assert.equal(usage.length, 1);
  assert.equal(usage[0]?.turns, 2);
  assert.ok(Math.abs(usage[0]!.costUsd - 0.00301) < 1e-12);
  assert.equal(usage[0]?.costStatus, "estimated");
});

test("codex: a missing binary is unavailable", async () => {
  assert.equal(await new CodexDriver("/nonexistent/codex").available(), false);
  assert.equal(await new CodexDriver(fakeCodex("ok").bin).available(), true);
});

test("codex: helpers unwrap shells and count cached tokens apart", () => {
  assert.equal(unwrapShell("bash -lc 'git status'"), "git status");
  assert.equal(unwrapShell('/bin/zsh -lc "ls -la"'), "ls -la");
  assert.equal(unwrapShell(["rg", "-n", "foo"]), "rg -n foo");
  assert.deepEqual(usageFromTurn({ input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 }, "m"), {
    costUsd: 0,
    costStatus: "unknown",
    inputTokens: 6,
    outputTokens: 2,
    cacheReadTokens: 4,
    cacheWriteTokens: 0,
    turns: 1,
    model: "m",
  });
});

/** A simulated driver under another name, recording what it ran. */
function named(name: string, available = true) {
  const sim = new SimulatedDriver(5);
  const ran: { task: string; resume?: string }[] = [];
  const tuned: { model?: string; effort?: string }[] = [];
  const checked: { task: string; checks?: string[] }[] = [];
  const d: AgentDriver & { ran: typeof ran; tuned: typeof tuned; checked: typeof checked } = {
    name,
    label: name,
    ran,
    tuned,
    checked,
    available: async () => available,
    run: (ctx: RunContext): Promise<RunResult> => {
      ran.push({ task: ctx.task.id, resume: ctx.resumeSession });
      tuned.push({ model: ctx.model, effort: ctx.effort });
      checked.push({ task: ctx.task.id, checks: ctx.checks });
      return sim.run(ctx);
    },
  };
  return d;
}

test("registry: auto keeps a saved real agent, skips a saved simulated one, and falls back in order", async () => {
  const claude = named("claude-code");
  const codex = named("codex");
  const sim = named("simulated");
  const missingClaude = named("claude-code", false);
  assert.equal((await resolveDefaultDriver("auto", "codex", [claude, codex, sim])).name, "codex");
  assert.equal((await resolveDefaultDriver("auto", "simulated", [claude, codex, sim])).name, "claude-code");
  assert.equal((await resolveDefaultDriver("auto", null, [missingClaude, codex, sim])).name, "codex");
  assert.equal((await resolveDefaultDriver("auto", null, [missingClaude, sim])).name, "simulated");
  assert.equal((await resolveDefaultDriver("simulated", "codex", [claude, codex, sim])).name, "simulated");
  await assert.rejects(resolveDefaultDriver("gemini", null, [claude]), /Unknown agent/);
});

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "crane-drivers-"));
  const checkout = join(root, "checkout");
  sh(root, "init", "-q", "-b", "main", checkout);
  writeFileSync(join(checkout, "README.md"), "hi\n");
  sh(checkout, "add", "README.md");
  sh(checkout, "commit", "-q", "-m", "start");
  const store = new Store(join(root, "crane.db"));
  const actions = new OperatorActions(store);
  const repo = await actions.connectRepo(HOST,checkout, "drivers");
  store.setRepoChecks(repo.id, ["true"]);
  return { store, actions, repo };
}

/** Finished its work: an investigate-only task with findings waits for the operator, otherwise it's done. */
const finished = (store: Store, id: string) => ["done", "needs_review"].includes(store.getTask(id)!.status);

const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), `timed out waiting for ${what}`);
};

/** Start a factory that's stopped, and its store closed, when the test ends, pass or fail. */
function startFactory(t: TestContext, store: Store, drivers: AgentDriver | AgentDriver[], crewSize = 1) {
  const factory = new Factory(store, drivers, { crewSize, tickMs: 10 });
  t.after(async () => {
    await factory.stop({ graceMs: 200 });
    store.close();
  });
  factory.start();
  return factory;
}

test("factory: each task runs on the agent it asked for, else the operator's default", async (t) => {
  const { store, actions, repo } = await setup();
  const claude = named("claude-code");
  const codex = named("codex");
  const base = { kind: "maintenance" as const, brief: "", repoId: repo.id, autonomy: "observe" as const };
  const onDefault = actions.createTask({ ...base, title: "Default" });
  const onCodex = actions.createTask({ ...base, title: "Codex", driver: "codex" });

  startFactory(t, store, [claude, codex], 2);
  await until(() => finished(store, onDefault.id) && finished(store, onCodex.id), "both tasks to finish");

  assert.deepEqual(claude.ran.map((r) => r.task), [onDefault.id]);
  assert.deepEqual(codex.ran.map((r) => r.task), [onCodex.id]);
  assert.deepEqual(store.listRuns(onCodex.id).map((r) => r.driver), ["codex"], "the ledger says who ran it");

  // The operator switches the default: the next task without a choice follows it.
  store.setSetting("factory_driver", "codex");
  const later = actions.createTask({ ...base, title: "Later" });
  await until(() => finished(store, later.id), "the later task to finish");
  assert.deepEqual(codex.ran.map((r) => r.task), [onCodex.id, later.id]);
});

test("factory: each run uses the model and effort saved for its agent, read fresh every run", async (t) => {
  const { store, actions, repo } = await setup();
  const claude = named("claude-code");
  const codex = named("codex");
  const base = { kind: "maintenance" as const, brief: "", repoId: repo.id, autonomy: "observe" as const };
  await actions.configureDriver(HOST,"codex", { model: "gpt-chosen", effort: "xhigh" });
  startFactory(t, store, [claude, codex], 2);

  const first = [actions.createTask({ ...base, title: "Claude" }), actions.createTask({ ...base, title: "Codex", driver: "codex" })];
  await until(() => first.every((x) => finished(store, x.id)), "both tasks to finish");
  assert.deepEqual(codex.tuned, [{ model: "gpt-chosen", effort: "xhigh" }]);
  assert.deepEqual(claude.tuned, [{ model: undefined, effort: undefined }], "one agent's settings don't leak into another's");

  // Changed while the factory runs: the next run picks it up without a restart.
  await actions.configureDriver(HOST,"claude-code", { model: "opus", effort: "max" });
  const later = actions.createTask({ ...base, title: "Later" });
  await until(() => finished(store, later.id), "the later task to finish");
  assert.deepEqual(claude.tuned.at(-1), { model: "opus", effort: "max" });
});

test("factory: follow-up model and effort override saved settings only for the chosen task", async (t) => {
  const { store, actions, repo } = await setup();
  const codex = named("codex");
  const claude = named("claude-code");
  await actions.configureDriver(HOST,"codex", { model: "gpt-saved", effort: "medium" });
  const parent = actions.createTask({ kind: "maintenance", title: "Review", brief: "", repoId: repo.id,
    autonomy: "observe", driver: "claude-code" });
  store.updateTask(parent.id, { status: "needs_review", report: { summary: "Review", changedFiles: [], findings: [
    { title: "Fix", detail: "Fix it", impact: "low", effort: "small" },
  ] } });
  const tuned = actions.followUp(parent.id, 0, { driver: "codex", model: "gpt-task", effort: "xhigh" });
  const partial = actions.followUp(parent.id, 0, { driver: "codex", effort: "low" });
  const untuned = actions.followUp(parent.id, 0, { driver: "codex" });
  // Simulate a restart with a session whose driver owns its continuation.
  store.finishRun(store.startRun({ taskId: tuned.id, kind: "work", agentId: null, driver: "codex" }), "cancelled", null);
  store.updateTask(tuned.id, { sessionId: "saved-session" });
  startFactory(t, store, [claude, codex]);
  await until(() => [tuned, partial, untuned].every(task => finished(store, task.id)), "follow-ups to finish");
  const tuningFor = (id: string) => codex.tuned[codex.ran.findIndex(run => run.task === id)];
  assert.deepEqual(tuningFor(tuned.id), { model: "gpt-task", effort: "xhigh" });
  assert.deepEqual(tuningFor(partial.id), { model: "gpt-saved", effort: "low" });
  assert.deepEqual(tuningFor(untuned.id), { model: "gpt-saved", effort: "medium" });
  assert.equal(codex.ran.find(run => run.task === tuned.id)?.resume, "saved-session");
  assert.equal(claude.ran.length, 0, "the follow-ups use the selected agent");
});

test("factory: a run that changes code is told the checks Crane runs after it; an investigate-only run isn't", async (t) => {
  const { store, actions, repo } = await setup();
  const agent = named("claude-code");
  const base = { kind: "maintenance" as const, brief: "", repoId: repo.id };
  const propose = actions.createTask({ ...base, title: "Change", autonomy: "propose" });
  const observe = actions.createTask({ ...base, title: "Look", autonomy: "observe" });
  startFactory(t, store, agent);
  await until(() => finished(store, propose.id) && finished(store, observe.id), "both tasks to finish");
  const checksFor = (id: string) => agent.checked.find((c) => c.task === id)?.checks;
  assert.deepEqual(checksFor(propose.id), ["true"], "the repo's configured checks reach the driver");
  assert.equal(checksFor(observe.id), undefined, "Crane runs no checks after an investigate-only run");
  assert.ok(store.getTask(propose.id)!.report!.validation!.some((v) => v.command === "true"), "and Crane did run them");
});

test("driver settings: validated per agent, cleared with default, and shown in the catalog", async () => {
  const store = new Store(":memory:");
  const actions = new OperatorActions(store);
  let catalog = await actions.configureDriver(HOST,"claude-code", { model: " claude-opus-5-5[1m] ", effort: "HIGH" });
  let claude = catalog.find((d) => d.name === "claude-code")!;
  assert.equal(claude.model, "claude-opus-5-5[1m]");
  assert.equal(claude.effort, "high");
  assert.deepEqual(claude.efforts, ["low", "medium", "high", "xhigh", "max"]);
  assert.ok(claude.models.includes("opus"));
  assert.equal(catalog.find((d) => d.name === "codex")!.model, null, "settings belong to one agent");

  // Leaving a field out keeps it; "default" or null clears it.
  catalog = await actions.configureDriver(HOST,"claude-code", { effort: "default" });
  claude = catalog.find((d) => d.name === "claude-code")!;
  assert.equal(claude.model, "claude-opus-5-5[1m]");
  assert.equal(claude.effort, null);
  catalog = await actions.configureDriver(HOST,"claude-code", { model: null });
  assert.equal(catalog.find((d) => d.name === "claude-code")!.model, null);

  await assert.rejects(actions.configureDriver(HOST,"claude-code", { effort: "minimal" }), /Claude Code takes effort low, medium, high, xhigh, max/);
  await assert.rejects(actions.configureDriver(HOST,"codex", { effort: "max" }), /Codex takes effort minimal/);
  await assert.rejects(actions.configureDriver(HOST,"codex", { model: "--dangerously-bypass-approvals-and-sandbox" }), /doesn't look like a model name/);
  await assert.rejects(actions.configureDriver(HOST,"codex", { model: "gpt 5" }), /doesn't look like a model name/);
  await assert.rejects(actions.configureDriver(HOST,"simulated", { model: "x" }), /doesn't call a model/);
  await assert.rejects(actions.configureDriver(HOST,"nope", { model: "x" }), /Unknown agent/);
  assert.equal((await actions.drivers()).find((d) => d.name === "codex")!.effort, null, "a refused change saves nothing");
  store.close();
});

test("factory: a task asking for an agent that isn't installed fails with a way forward", async (t) => {
  const { store, actions, repo } = await setup();
  const task = actions.createTask({ kind: "maintenance", title: "X", brief: "", repoId: repo.id, autonomy: "observe", driver: "codex" });
  startFactory(t, store, [named("claude-code"), named("codex", false)]);
  await until(() => store.getTask(task.id)!.status === "failed", "the task to fail");
  const err = store.listEvents(task.id).find((e) => e.type === "error")!;
  assert.match(err.message, /Codex isn't installed/);
  assert.match(err.message, /retry the task on another agent/);
});

test("factory: an interrupted task resumes on the agent that owns its session, even after the default changes", async (t) => {
  const { store, actions, repo } = await setup();
  const claude = named("claude-code");
  const codex = named("codex");
  const task = actions.createTask({ kind: "maintenance", title: "X", brief: "", repoId: repo.id, autonomy: "observe" });
  // An earlier factory started it on Claude Code, then stopped.
  store.finishRun(store.startRun({ taskId: task.id, kind: "work", agentId: null, driver: "claude-code" }), "cancelled", null);
  store.updateTask(task.id, { sessionId: "claude-session" });
  store.setSetting("factory_driver", "codex");

  startFactory(t, store, [codex, claude]);
  await until(() => finished(store, task.id), "the task to finish");
  assert.deepEqual(claude.ran, [{ task: task.id, resume: "claude-session" }]);
  assert.equal(codex.ran.length, 0);
});

test("factory: a session from an agent this factory can't run isn't handed to another", async (t) => {
  const { store, actions, repo } = await setup();
  const codex = named("codex");
  const task = actions.createTask({ kind: "maintenance", title: "X", brief: "", repoId: repo.id, autonomy: "observe" });
  store.finishRun(store.startRun({ taskId: task.id, kind: "work", agentId: null, driver: "claude-code" }), "cancelled", null);
  store.updateTask(task.id, { sessionId: "claude-session" });

  startFactory(t, store, codex);
  await until(() => finished(store, task.id), "the task to finish");
  assert.deepEqual(codex.ran, [{ task: task.id, resume: undefined }]);
  assert.ok(store.listEvents(task.id).some((e) => /Switching to codex/i.test(e.message)));
});

test("actions: agents are checked, kept on retry and follow-up, and can be changed on retry", async () => {
  const { store, actions, repo } = await setup();
  const base = { kind: "maintenance" as const, title: "X", brief: "", repoId: repo.id, autonomy: "observe" as const };
  assert.throws(() => actions.createTask({ ...base, driver: "gemini" }), /Unknown agent/);
  assert.equal(actions.createTask({ ...base, driver: "default" }).driver, null);

  const t = actions.createTask({ ...base, driver: "codex" });
  assert.equal(actions.retry(t.id).driver, "codex", "retry keeps the agent");
  assert.equal(actions.retry(t.id, { driver: "claude-code" }).driver, "claude-code");
  assert.equal(actions.retry(t.id, { driver: null }).driver, null, "or goes back to the default");
  assert.ok(store.listEvents(t.id).some((e) => /on Claude Code$/.test(e.message)));

  store.updateTask(t.id, { report: { summary: "", findings: [{ title: "F", detail: "", impact: "low", effort: "small" }], changedFiles: [] } });
  assert.equal(actions.followUp(t.id, 0).driver, "codex");

  await assert.rejects(actions.setDefaultDriver(HOST,"gemini"), /Unknown agent/);
  const catalog = await actions.setDefaultDriver(HOST,"simulated");
  assert.equal(catalog.find((d) => d.isDefault)?.name, "simulated");
  assert.deepEqual(
    catalog.map((d) => d.name),
    ["claude-code", "codex", "simulated"],
  );
  store.close();
});

test("crew: preferences persist, on-call members take no work until activated", async (t) => {
  const store = new Store(":memory:");
  const actions = new OperatorActions(store);
  const repo = store.addRepo({ path: process.cwd(), name: "crew-test" });
  const claude = named("claude-code");
  const codex = named("codex");
  const factory = startFactory(t, store, [claude, codex]);
  assert.equal(store.listAgents().length, 8);
  assert.equal(store.listAgents().filter((a) => a.active).length, 1);
  await actions.configureCrew(HOST,"a-jib", { active: false });
  // Use the store to select a test driver without depending on installed CLIs.
  store.setSetting("crew_driver_a-hoist", "codex");
  const task = actions.createTask({ kind: "maintenance", title: "On call", brief: "", repoId: repo.id, autonomy: "observe" });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(store.getTask(task.id)!.status, "queued");
  await actions.configureCrew(HOST,"a-hoist", { active: true });
  await until(() => finished(store, task.id), "activated member to take work");
  assert.equal(store.getTask(task.id)!.agentId, "a-hoist");
  assert.deepEqual(codex.ran.map((r) => r.task), [task.id]);
  assert.equal(claude.ran.length, 0);
  const explicit = actions.createTask({ kind: "maintenance", title: "Explicit", brief: "", repoId: repo.id, autonomy: "observe", driver: "claude-code" });
  await until(() => finished(store, explicit.id), "explicit choice to override member default");
  assert.deepEqual(claude.ran.map((r) => r.task), [explicit.id]);
  const resumed = actions.createTask({ kind: "maintenance", title: "Resumed", brief: "", repoId: repo.id, autonomy: "observe" });
  store.finishRun(store.startRun({ taskId: resumed.id, kind: "work", agentId: null, driver: "claude-code" }), "cancelled", null);
  store.updateTask(resumed.id, { sessionId: "previous-session" });
  await until(() => finished(store, resumed.id), "session owner to override member default");
  assert.deepEqual(claude.ran.at(-1), { task: resumed.id, resume: "previous-session" });
  await factory.stop();
  const restarted = new Factory(store, [claude, codex], { crewSize: 4 });
  restarted.start();
  try {
    assert.deepEqual(store.listAgents().filter((a) => a.active).map((a) => a.id), ["a-hoist"]);
    assert.equal(store.listAgents().find((a) => a.id === "a-hoist")!.defaultDriver, "codex");
  } finally { await restarted.stop(); }
});

test("crew actions validate preferences and allow following the factory default", async () => {
  const store = new Store(":memory:");
  const actions = new OperatorActions(store);
  store.upsertAgent({ id: "a-jib", name: "Jib", driver: "simulated" });
  await assert.rejects(actions.configureCrew(HOST,"missing", { active: true }), /No crew member/);
  await assert.rejects(actions.configureCrew(HOST,"a-jib", { defaultDriver: "unknown" }), /Unknown agent/);
  await actions.configureCrew(HOST,"a-jib", { active: false, defaultDriver: "simulated" });
  assert.equal(store.listAgents()[0]!.active, false);
  assert.equal(store.listAgents()[0]!.defaultDriver, "simulated");
  await actions.configureCrew(HOST,"a-jib", { defaultDriver: null });
  assert.equal(store.listAgents()[0]!.defaultDriver, null);
  assert.equal(store.listAgents()[0]!.active, false);
  store.close();
});

test("crew: putting a working member on-call lets it finish without taking another task", async (t) => {
  const store = new Store(":memory:");
  const actions = new OperatorActions(store);
  const repo = store.addRepo({ path: process.cwd() });
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const driver: AgentDriver = {
    name: "simulated", label: "Simulated", available: async () => true,
    run: async () => { await done; return { report: { summary: "Done", findings: [], changedFiles: [] } }; },
  };
  startFactory(t, store, driver);
  const first = actions.createTask({ kind: "maintenance", title: "First", brief: "", repoId: repo.id, autonomy: "observe" });
  await until(() => store.listRuns(first.id).length > 0, "first task to start");
  await actions.configureCrew(HOST,"a-jib", { active: false });
  assert.equal(store.getTask(first.id)!.status, "running");
  const second = actions.createTask({ kind: "maintenance", title: "Second", brief: "", repoId: repo.id, autonomy: "observe" });
  finish();
  await until(() => finished(store, first.id), "current task to finish");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(store.getTask(second.id)!.status, "queued");
  await actions.configureCrew(HOST,"a-boom", { active: true });
  await until(() => finished(store, second.id), "another member to take the queued task");
  assert.equal(store.getTask(second.id)!.agentId, "a-boom");
});
