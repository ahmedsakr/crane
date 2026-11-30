import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkHandleCommand } from "../packages/agent-drivers/src/claude-guard.js";
import { checkResultsSummary } from "../packages/agent-drivers/src/claude-evidence.js";
import { ClaudeStream } from "../packages/agent-drivers/src/claude-stream.js";
import { failureDigest, testCounts } from "../packages/agent-drivers/src/check-output.js";
import { CHECKS_DIR, LOST_EXIT, STILL_RUNNING_EXIT, checkRecordsSince, readCheckRecord, type CheckRecord } from "../packages/agent-drivers/src/check-results.js";
import { checkHandleBrief } from "../packages/agent-drivers/src/prompt-briefs.js";
import { specifiers } from "./support/imports.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const driverSrc = join(root, "packages", "agent-drivers", "src");
const handle = join(root, "packages", "agent-drivers", "dist", "check-handle.js");
const node = JSON.stringify(process.execPath);

function worktree(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), "crane-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function handleRun(cwd: string, args: string[]) {
  return spawnSync(process.execPath, [handle, ...args], { cwd, encoding: "utf8", timeout: 30_000 });
}

function record(cwd: string, name: string): CheckRecord | null {
  return readCheckRecord(join(cwd, CHECKS_DIR), name);
}

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
}

test("check handle: the package build emits it, and driver sources point agents at the build", () => {
  assert.ok(existsSync(handle), "npm run build:packages compiles dist/check-handle.js");
  assert.equal(checkHandleCommand(), `node '${handle}'`);
});

test("check handle: run records the check's own exit code, logs its output, and exits with it", (t) => {
  const cwd = worktree(t);
  const output = "unrelated log line\n# tests 3\n# pass 3\n# fail 0\n";
  writeFileSync(join(cwd, "counts.txt"), output);
  const passed = handleRun(cwd, ["run", "ok", "--", node, "-e", JSON.stringify("process.stdout.write(require('node:fs').readFileSync('counts.txt'))")]);
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /^crane-check ok: passed \(exit 0\) after \d+\.\ds; tests 3, pass 3, fail 0; full log [^\n]+\n$/);
  assert.ok(passed.stdout.includes(JSON.stringify(join(cwd, CHECKS_DIR, "ok.log"))));
  assert.deepEqual(handleRun(cwd, ["wait", "ok"]).stdout, passed.stdout);
  assert.equal(record(cwd, "ok")?.exitCode, 0);
  assert.equal(record(cwd, "ok")?.status, "passed");
  assert.equal(readFileSync(join(cwd, CHECKS_DIR, "ok.log"), "utf8"), output);
  assert.equal(readFileSync(join(cwd, CHECKS_DIR, ".gitignore"), "utf8"), "*\n", "records never get committed");

  // Passing output doesn't make a failing process pass.
  const failed = handleRun(cwd, ["run", "bad", "--", node, "-e", JSON.stringify("console.log('# fail 0'); process.exit(3)")]);
  assert.equal(failed.status, 3);
  assert.equal(record(cwd, "bad")?.status, "failed");
  assert.equal(record(cwd, "bad")?.exitCode, 3);
  assert.equal(handleRun(cwd, ["wait", "bad"]).status, 3, "wait returns the recorded exit code");
});

const failures = [
  "ok 1 - an unrelated pass",
  "not ok 2 - validates account totals",
  "  ---",
  "  error: 'Expected 20'",
  "  ...",
  "src/check.ts(12,2): \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType 'string' is not assignable to type 'number'.",
  "TypeError: Cannot read properties of undefined",
  ...Array.from({ length: 80 }, (_, i) => `src/check.ts(${i + 20},2): error TS2345: ${"long".repeat(200)}`),
  ...Array.from({ length: 300 }, () => "unrelated trailing log line"),
];

test("check output: failure digest finds diagnostics before a long tail and bounds output", async (t) => {
  const log = join(worktree(t), "check.log");
  writeFileSync(log, failures.join("\n"));
  const digest = await failureDigest(log);
  assert.match(digest, /not ok 2 - validates account totals\n  ---\n  error: 'Expected 20'\n  \.\.\./);
  assert.match(digest, /error TS2322/);
  assert.match(digest, /TypeError: Cannot read properties/);
  assert.doesNotMatch(digest, /an unrelated pass|unrelated trailing log line/);
  const lines = digest.split("\n");
  assert.equal(lines.length, 59);
  assert.ok(lines.every((line) => line.length <= 400));
  writeFileSync(log, "ordinary output\ncommand failed\n");
  assert.equal(await failureDigest(log), "ordinary output\ncommand failed");
});

test("check output: node:test counts come from the last summary", async (t) => {
  const log = join(worktree(t), "check.log");
  writeFileSync(log, "# tests 1\n# pass 1\n# fail 0\nℹ tests 3\nℹ pass 2\nℹ fail 0\nℹ skipped 1\n" + "final log line\n".repeat(100));
  assert.equal(await testCounts(log), "tests 3, pass 2, fail 0, skipped 1");
});

test("check output: spec failure titles are included once with diagnostics", async (t) => {
  const log = join(worktree(t), "check.log");
  writeFileSync(log, "✖ checks totals (1ms)\nℹ fail 1\n\n✖ failing tests:\n\ntest at example.test.js:1:1\n✖ checks totals (1ms)\n  Error: expected 20\n");
  assert.equal(await failureDigest(log), "✖ checks totals (1ms)\n  Error: expected 20");
});

test("check handle: failing run and wait print the bounded digest", (t) => {
  const cwd = worktree(t);
  writeFileSync(join(cwd, "failures.txt"), failures.join("\n"));
  const run = handleRun(cwd, ["run", "errors", "--", node, "-e", JSON.stringify("process.stdout.write(require('node:fs').readFileSync('failures.txt')); process.exitCode = 2")]);
  assert.equal(run.status, 2, run.error?.message ?? run.stderr);
  assert.match(run.stdout, /not ok 2 - validates account totals/);
  assert.match(run.stdout, /error TS2322/);
  assert.match(run.stdout, /crane-check errors: failed \(exit 2\)/);
  assert.equal(run.stdout.trimEnd().split("\n").length, 60);
  const waited = handleRun(cwd, ["wait", "errors"]);
  assert.equal(waited.status, 2);
  assert.equal(waited.stdout, run.stdout);
});

test("check handle: wait is bounded while a check runs, then returns its result", async (t) => {
  const cwd = worktree(t);
  const runner = spawn(process.execPath, [handle, "run", "slow", "--", node, "-e", JSON.stringify("setTimeout(() => process.exit(4), 3000)")], { cwd, stdio: "ignore" });
  const exited = new Promise((resolve) => runner.on("exit", resolve));
  const early = handleRun(cwd, ["wait", "slow", "--timeout", "0"]);
  assert.equal(early.status, STILL_RUNNING_EXIT, early.stdout + early.stderr);
  assert.match(early.stdout, /still running after .*Run wait again/);
  const twin = handleRun(cwd, ["run", "slow", "--", "true"]);
  assert.equal(twin.status, 64, "a second run with the same name can't overwrite the running one");
  assert.match(twin.stderr, /a check named slow is already running/);
  const done = handleRun(cwd, ["wait", "slow", "--timeout", "20"]);
  assert.equal(done.status, 4, done.stdout + done.stderr);
  assert.match(done.stdout, /crane-check slow: failed \(exit 4\)/);
  assert.equal(await exited, 4);
});

test("check handle: a runner that stopped without a result is reported as unknown, never passed", (t) => {
  const cwd = worktree(t);
  const gone = spawnSync(process.execPath, ["-e", "process.pid"]).pid!;
  const dir = join(cwd, CHECKS_DIR);
  mkdirSync(dir, { recursive: true });
  const lost: CheckRecord = {
    name: "lost", command: "npm test", pid: gone, status: "running", exitCode: null, signal: null,
    startedAt: new Date().toISOString(), finishedAt: null, log: join(dir, "lost.log"),
    startFingerprint: null, finishFingerprint: null,
  };
  writeFileSync(join(dir, "lost.json"), JSON.stringify(lost));
  const out = handleRun(cwd, ["wait", "lost"]);
  assert.equal(out.status, LOST_EXIT);
  assert.match(out.stdout, /outcome is unknown/);
  assert.equal(handleRun(cwd, ["run", "../x", "--", "true"]).status, 64, "names can't leave the checks directory");
});

test("check handle: the Claude stream adds this invocation's recorded results to the report", (t) => {
  const cwd = worktree(t);
  git(cwd, "init");
  writeFileSync(join(cwd, "source.txt"), "before\n");
  git(cwd, "add", "source.txt");
  git(cwd, "-c", "user.name=Crane Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Start");
  assert.equal(handleRun(cwd, ["run", "earlier", "--", node, "-e", "0"]).status, 0);
  const stream = new ClaudeStream({ cwd, signal: new AbortController().signal, emit: () => {} }, { allowed: [], denied: [] });
  const rewrite = (path: string, contents: string) => JSON.stringify(`require('node:fs').writeFileSync('${path}', '${contents}')`);
  assert.equal(handleRun(cwd, ["run", "during", "--", node, "-e", rewrite("source.txt", "during")]).status, 0);
  const during = record(cwd, "during")!;
  assert.ok(during.startFingerprint && during.finishFingerprint);
  assert.notEqual(during.startFingerprint, during.finishFingerprint);
  writeFileSync(join(cwd, "source.txt"), "before\n");
  writeFileSync(join(cwd, "new.txt"), "first");
  assert.equal(handleRun(cwd, ["run", "typecheck", "--", node, "-e", "0"]).status, 0);
  const typecheck = record(cwd, "typecheck")!;
  assert.ok(typecheck.startFingerprint);
  assert.equal(typecheck.startFingerprint, typecheck.finishFingerprint);
  writeFileSync(join(cwd, "new.txt"), "second");
  assert.equal(handleRun(cwd, ["run", "test", "--", node, "-e", JSON.stringify("process.exit(1)")]).status, 1);
  stream.handle({ type: "result", subtype: "success", result: "Done" });
  const summary = stream.finish({ code: 0, stderr: "" }).report.summary;
  assert.match(summary, /Crane check handle results for this invocation/);
  assert.match(summary, /during: passed \(exit 0\) \[stale: worktree changed after the check started\]/);
  assert.match(summary, /typecheck: passed \(exit 0\) \[stale: worktree changed after the check started\]/);
  assert.match(summary, /test: failed \(exit 1\),/);
  assert.doesNotMatch(summary, /earlier/, "records from before the invocation describe an earlier one");
  assert.equal(checkResultsSummary(checkRecordsSince(join(cwd, "missing"), new Date(0)), null), "");
});

test("check handle: briefed only when available, and imports only Node", () => {
  assert.equal(checkHandleBrief(undefined), "");
  const brief = checkHandleBrief("node '/x/check-handle.js'");
  assert.match(brief, /node '\/x\/check-handle\.js' run <name> -- <command>/);
  assert.match(brief, /Exit 75 means it is still running/);
  assert.deepEqual(specifiers(join(driverSrc, "check-handle.ts")).filter((spec) => !spec.startsWith("node:")), ["./check-results.js", "./check-output.js"]);
  assert.deepEqual(specifiers(join(driverSrc, "check-output.ts")).filter((spec) => !spec.startsWith("node:")), []);
  assert.deepEqual(specifiers(join(driverSrc, "check-results.ts")).filter((spec) => !spec.startsWith("node:")), []);
});
