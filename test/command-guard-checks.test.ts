import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRoute, classifyToolCall, type GuardContext } from "@crane/agent-policy";
import { checkName, matchedCheck } from "../packages/agent-policy/src/guard-checks.js";
import { encodeGuardContext } from "../packages/agent-drivers/src/command-guard-protocol.js";
import { checkHandleCommand } from "../packages/agent-drivers/src/claude-guard.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const hook = join(root, "packages", "agent-drivers", "dist", "command-guard-hook.js");
const handle = "node '/crane/dist/check-handle.js'";

const base: GuardContext = {
  access: "most", profile: "worktree", worktree: "/work/task", checkout: "/repos/app",
  defaultBranch: "main", craneHome: "/factory", home: "/home/operator", allowed: [],
};
const routed: GuardContext = { ...base, checks: ["npm test", "npm run typecheck"], checkHandle: handle };

const bash = (command: string) => ({ tool: "Bash", input: { command } });
const route = (command: string, ctx: GuardContext = routed) => checkRoute(bash(command), ctx)?.command ?? null;

function runHook(ctx: GuardContext, input: Record<string, unknown>): { status: number | null; stdout: string; stderr: string } {
  const stdin = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: input, tool_use_id: "toolu_1" });
  const out = spawnSync(process.execPath, [hook, encodeGuardContext(ctx)], { input: stdin, encoding: "utf8", timeout: 20_000 });
  return { status: out.status, stdout: out.stdout, stderr: out.stderr };
}

test("check routing: a configured check, with 2>&1 and output filters, runs through the handle", () => {
  const test = `${handle} run test -- 'npm test'`;
  assert.equal(route("npm test 2>&1 | tail -20"), test);
  assert.equal(route("npm test"), test);
  assert.equal(route("  npm test|tail -n 40  "), test);
  assert.equal(route(`npm test 2>&1 | grep -E 'fail|not ok' | head -n 5`), test);
  assert.equal(route(`npm run typecheck 2>&1 | grep "error TS"`), `${handle} run typecheck -- 'npm run typecheck'`);
});

test("check routing: names are short and unique, and the longest check wins", () => {
  assert.equal(checkName("npm test"), "test");
  assert.equal(checkName("npm run typecheck"), "typecheck");
  assert.equal(checkName("cargo test --all"), "cargo-test-all");
  assert.equal(checkName("npm run test:unit"), "test-unit");
  assert.equal(checkName("./!!"), "check");
  assert.equal(matchedCheck("npm run test:unit | tail", ["npm run test", "npm run test:unit"]), "npm run test:unit");
  const twins = { ...routed, checks: ["npm test", "yarn test"] };
  assert.equal(route("yarn test", twins), `${handle} run test-2 -- 'yarn test'`);
  const quoted = { ...routed, checks: ["npm run build && npm test"] };
  assert.equal(route("npm run build && npm test | tail", quoted), `${handle} run build-npm-test -- 'npm run build && npm test'`, "a check runs as one quoted argument");
});

test("check routing: commands that aren't exactly a configured check are left alone", () => {
  const untouched = [
    "npm run lint | tail", "npm testing", "npm test -- --grep x", "npm run typecheck:watch", "echo npm test",
    // Compound commands with other operations.
    "npm test && git status", "npm test; rm -rf dist", "cd sub && npm test", "npm test || true", "npm test &",
    "npm test | tail > out.txt", "npm test 2>&1 | tee log.txt", "npm test | sort", "npm test | tail $(whoami)",
    "npm test | grep `id`", "npm test | tail -20\nrm -rf x", "npm test > log 2>&1", "(npm test) | tail", "npm test |& tail",
    `npm test | grep "$HOME"`,
  ];
  for (const command of untouched) {
    assert.equal(route(command), null, command);
    assert.deepEqual(classifyToolCall(bash(command), routed), classifyToolCall(bash(command), base), `${command}: classified exactly as before`);
  }
});

test("check routing: only most-commands worktree and job runs with a built handle route checks", () => {
  for (const access of ["listed", "auto"] as const) assert.equal(route("npm test | tail", { ...routed, access }), null, access);
  assert.equal(route("npm test | tail", { ...routed, profile: "inspect" }), null);
  assert.equal(route("npm test | tail", { ...routed, profile: "job" }), `${handle} run test -- 'npm test'`);
  assert.equal(route("npm test | tail", { ...routed, checkHandle: undefined }), null);
  assert.equal(route("npm test | tail", { ...routed, checks: [] }), null);
});

test("check routing: nothing refused today is rewritten or allowed", () => {
  const refused: [string, Partial<GuardContext>][] = [
    ["git push origin HEAD | tail", { checks: ["git push origin HEAD"] }],
    ["npm publish 2>&1 | tail", { checks: ["npm publish"] }],
    ["npm test | grep crane.db", {}],
    ["crane approve t-1 | tail", { checks: ["crane approve t-1"] }],
  ];
  for (const [command, extra] of refused) {
    const ctx = { ...routed, ...extra };
    assert.equal(classifyToolCall(bash(command), ctx).decision, "deny", command);
    assert.equal(route(command, ctx), null, command);
    const answer = JSON.parse(runHook(ctx, { command }).stdout).hookSpecificOutput;
    assert.equal(answer.permissionDecision, "deny", command);
    assert.equal(answer.updatedInput, undefined, command);
  }
  const unsafeHandle = { ...routed, checkHandle: "git push origin HEAD; node" };
  assert.equal(route("npm test", unsafeHandle), null, "a replacement the guard would refuse isn't used");
});

test("check routing: the hook allows with updatedInput, keeps other fields and tells the model why", () => {
  const run = runHook(routed, { command: "npm test 2>&1 | tail -20", description: "Run tests", timeout: 600000 });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "crane-guard allow toolu_1\n");
  const answer = JSON.parse(run.stdout).hookSpecificOutput;
  assert.equal(answer.permissionDecision, "allow");
  assert.deepEqual(answer.updatedInput, { command: `${handle} run test -- 'npm test'`, description: "Run tests", timeout: 600000 });
  assert.match(answer.permissionDecisionReason, /configured check `npm test` through Crane's check handle/);
  assert.match(answer.additionalContext, /records its exit code under \.crane\/checks\//);
  const plain = runHook(routed, { command: "npm run lint | tail" });
  assert.deepEqual(JSON.parse(plain.stdout), JSON.parse(runHook(base, { command: "npm run lint | tail" }).stdout), "unconfigured commands answer as before");
});

test("check routing: the rewritten npm test runs through the real handle and records its exit code", (t) => {
  const command = checkHandleCommand();
  assert.ok(command, "npm run build:packages compiles dist/check-handle.js");
  const dir = mkdtempSync(join(tmpdir(), "crane-check-route-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "probe", private: true, scripts: { test: "node -e \"process.exit(3)\"" } }));
  const ctx: GuardContext = { ...routed, worktree: dir, checkout: dir, checks: ["npm test"], checkHandle: command };
  const answer = JSON.parse(runHook(ctx, { command: "npm test 2>&1 | tail -20" }).stdout).hookSpecificOutput;
  const out = spawnSync("/bin/sh", ["-c", answer.updatedInput.command], { cwd: dir, encoding: "utf8", timeout: 60_000 });
  assert.equal(out.status, 3, `${out.stdout}${out.stderr}`);
  assert.match(out.stdout, /crane-check test: /);
  const record = JSON.parse(readFileSync(join(dir, ".crane", "checks", "test.json"), "utf8"));
  assert.equal(record.command, "npm test");
  assert.equal(record.exitCode, 3);
  assert.equal(record.status, "failed");
});
