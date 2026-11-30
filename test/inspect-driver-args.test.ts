import { test } from "node:test";
import assert from "node:assert/strict";
import { ALWAYS_DENIED, classifyToolCall } from "@crane/agent-policy";
import type { AgentJob, RunContext } from "@crane/agent-protocol";
import type { Task } from "@crane/contracts";
import { claudeArgs, permissionMode, toolsFor } from "../packages/agent-drivers/src/claude-code.js";
import { guardCommand, guardForRun } from "../packages/agent-drivers/src/claude-guard.js";
import { claudeIsolationFrom } from "../packages/agent-drivers/src/cli.js";
import { decodeGuardContext, hookDecision } from "../packages/agent-drivers/src/command-guard-protocol.js";
import { ClaudeStream } from "../packages/agent-drivers/src/claude-stream.js";
import { resumePrompt, systemPrompt } from "../packages/agent-drivers/src/prompts.js";
import { CLAUDE_HELP, CLAUDE_VERSION } from "./support/fake-agents.js";

const task: Task = {
  id: "t-i", kind: "maintenance", title: "Inspect", brief: "Inspect", repoId: "r-i", autonomy: "observe", status: "running",
  agentId: null, branch: null, worktree: null, sessionId: null, driver: null, runnerId: null, model: null, effort: null, driverSettings: null,
  assignee: null, postmortemOf: null, preApprovedAt: null, prerequisites: [], prerequisitesWaivedAt: null, acceptance: [],
  acceptanceChecks: [], lookouts: [], report: null, costUsd: 0, createdAt: "", createdBy: null, scheduledAt: null,
  scheduleId: null, followUpOf: null, followUpFinding: null, startedAt: null, finishedAt: null,
};
const ctx: RunContext = {
  task, repo: { id: "r-i", name: "app", path: "/code/app", defaultBranch: "main", isFactory: false, addedAt: "" },
  cwd: "/code/app", signal: new AbortController().signal, emit: () => {},
};
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1]!;
const isolation = claudeIsolationFrom(CLAUDE_HELP, CLAUDE_VERSION);

test("inspect args: all three modes preserve the read-only baseline and write denies, without broad Bash or auto mode", () => {
  const tools = toolsFor("observe");
  for (const commandAccess of ["listed", "most", "auto"] as const) {
    const run = { ...ctx, commandAccess };
    const guard = guardForRun(run, []);
    const args = claudeArgs(run, "observe", tools, { guard, isolation });
    assert.ok(args.includes("--strict-mcp-config"));
    assert.equal(after(args, "--mcp-config"), '{"mcpServers":{}}');
    assert.equal(after(args, "--setting-sources"), "project,local");
    assert.deepEqual(after(args, "--allowedTools").split(","), tools.allowed, commandAccess);
    assert.deepEqual(after(args, "--disallowedTools").split(","), ["Edit", "Write", "MultiEdit", "NotebookEdit", ...ALWAYS_DENIED]);
    assert.ok(!tools.allowed.some((rule) => ["Bash", "Bash(*)", "Edit", "Write", "MultiEdit", "NotebookEdit"].includes(rule)));
    assert.equal(after(args, "--permission-mode"), commandAccess === "listed" ? "default" : "manual");
    assert.ok(!args.includes("--permission-prompts") && !args.includes("bypassPermissions"));
    assert.equal(permissionMode("observe", { ...guard!, access: "auto" }), "manual", "observe wins even if passed an auto guard");
    if (commandAccess === "listed") {
      assert.equal(guard, undefined);
      assert.deepEqual(JSON.parse(after(args, "--settings")), { autoMemoryEnabled: false });
      assert.ok(!args.includes("--include-hook-events"));
      continue;
    }
    const settings = JSON.parse(after(args, "--settings"));
    assert.equal(settings.autoMemoryEnabled, false);
    assert.equal(settings.autoMode, undefined, "no classifier settings for observe");
    const hook = settings.hooks.PreToolUse[0];
    assert.equal(hook.matcher, "Bash|Edit|Write|MultiEdit|NotebookEdit");
    assert.ok(args.includes("--include-hook-events"));
    const context = decodeGuardContext(hook.hooks[0].command.split(" ").at(-1));
    assert.equal(context.profile, "inspect");
    assert.equal(context.access, commandAccess);
    assert.equal(context.worktree, ctx.cwd);
    assert.equal(context.checkout, ctx.repo!.path);
    const verdict = classifyToolCall({ tool: "Bash", input: { command: "git log --oneline | head -20" } }, context);
    assert.equal(hookDecision(verdict, context.access, context.profile)?.hookSpecificOutput.permissionDecision, "allow");
  }
});

test("write, conflict and check-fix args isolate fresh and resumed sessions while retaining the guard", () => {
  const legacyIsolation = claudeIsolationFrom("  --settings <file>\n", "2.1.58 (Claude Code)");
  const jobs: (AgentJob | undefined)[] = [
    undefined,
    { kind: "resolve_conflicts", base: "main", files: ["src/a.ts"] },
    { kind: "fix_checks", base: "main", commit: "abc123", failures: [] },
  ];
  for (const job of jobs) {
    const run: RunContext = { ...ctx, task: { ...task, autonomy: "propose" }, job };
    const guard = guardForRun(run, [])!;
    for (const resume of [undefined, "previous-session"]) {
      const tools = toolsFor("propose");
      const options = { guard, resume };
      const args = claudeArgs(run, "propose", tools, { ...options, isolation });
      assert.deepEqual(claudeArgs(run, "propose", tools, { ...options, isolation: legacyIsolation }),
        claudeArgs(run, "propose", tools, options));
      assert.ok(args.includes("--strict-mcp-config"));
      assert.equal(after(args, "--mcp-config"), '{"mcpServers":{}}');
      assert.equal(after(args, "--setting-sources"), "project,local");
      assert.deepEqual(after(args, "--disallowedTools").split(","), ALWAYS_DENIED);
      assert.deepEqual(JSON.parse(after(args, "--settings")), {
        autoMemoryEnabled: false,
        hooks: { PreToolUse: [{ matcher: "Bash|Edit|Write|MultiEdit|NotebookEdit", hooks: [
          { type: "command", command: guardCommand(guard), timeout: 10 },
        ] }] },
      });
      assert.equal(args.includes("--resume"), resume !== undefined);
      if (resume) assert.equal(after(args, "--resume"), resume);
    }
  }
});

test("isolation omits unsupported flags and treats the MCP flags as a pair", () => {
  const old = claudeIsolationFrom("  --mcp-config <configs...>\n  --settings <file>\n", "2.1.58 (Claude Code)");
  const args = claudeArgs(ctx, "observe", toolsFor("observe"), { isolation: old });
  assert.deepEqual(args, claudeArgs(ctx, "observe", toolsFor("observe")));
  for (const flag of ["--strict-mcp-config", "--mcp-config", "--setting-sources", "--settings"]) {
    assert.ok(!args.includes(flag), flag);
  }
  const partial = claudeIsolationFrom("  --strict-mcp-config\n  --setting-sources <sources>\n", "2.1.59 (Claude Code)");
  assert.deepEqual(partial, { args: ["--setting-sources", "project,local"], disableAutoMemory: false });
  assert.equal(claudeIsolationFrom("  --settings <file>", "2.1.59 (Claude Code)").disableAutoMemory, true);
});

test("the user settings opt-out restores the exact pre-isolation argument vector", () => {
  const previous = process.env.CRANE_CLAUDE_USER_SETTINGS;
  const guarded = { ...ctx, commandAccess: "auto" as const, task: { ...task, autonomy: "propose" as const } };
  try {
    for (const run of [ctx, guarded]) {
      const { autonomy } = run.task;
      const tools = toolsFor(autonomy);
      const options = { guard: guardForRun(run, []), resume: "previous-session" };
      const baseline = claudeArgs(run, autonomy, tools, options);
      process.env.CRANE_CLAUDE_USER_SETTINGS = "1";
      assert.deepEqual(claudeArgs(run, autonomy, tools, { ...options, isolation }), baseline);
    }
  } finally {
    if (previous === undefined) delete process.env.CRANE_CLAUDE_USER_SETTINGS;
    else process.env.CRANE_CLAUDE_USER_SETTINGS = previous;
  }
});

test("inspect args: listed mode and unspecified access retain the previous arguments and prompt", () => {
  const tools = toolsFor("observe");
  assert.equal(guardForRun(ctx, []), undefined);
  assert.deepEqual(claudeArgs(ctx, "observe", tools), claudeArgs({ ...ctx, commandAccess: "listed" }, "observe", tools));
  for (const access of ["most", "auto"] as const) {
    const opts = { commandAccess: access };
    const prompt = systemPrompt(task, ctx.repo, undefined, opts);
    assert.match(prompt, /Read-only inspection commands on Crane's positive list are allowed/);
    assert.match(prompt, /Everything else stays blocked/);
    assert.doesNotMatch(prompt, /Most commands are allowed in this worktree/);
    assert.match(prompt, /A guard refusal is final/);
    // A resumed session gets the system prompt again, so its message only restates that refusals are final.
    assert.doesNotMatch(resumePrompt(ctx), /Most commands are allowed in this worktree/);
    assert.match(resumePrompt(ctx), /refusals are final/);
    assert.equal(systemPrompt(task, ctx.repo, undefined, { ...opts, sandboxed: true }), systemPrompt(task, ctx.repo, undefined, { sandboxed: true }));
  }
});

test("inspect stream: an auto repo never produces classifier-unavailable notes for an inspection run", () => {
  const events: string[] = [];
  const run = { ...ctx, commandAccess: "auto" as const, emit: (_type: string, message: string) => void events.push(message) };
  const stream = new ClaudeStream(run, toolsFor("observe"), undefined, guardForRun(run, []));
  stream.handle({ type: "system", subtype: "init", session_id: "inspect", permissionMode: "default" });
  assert.ok(!events.some((event) => event.includes("Auto mode wasn't available")));
});
