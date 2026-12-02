// A stand-in for `claude` and `codex` on a Crane container, for test/runners-e2e.test.ts.
// The executable that loads it is named after the agent it plays, and it appends one
// JSON line per call to calls.jsonl beside that executable. It reports which
// credential variables it can see by name, never their values.
//
// In a run it reads the brief from stdin and, unless the run is investigate-only:
// - resolves conflict markers in unmerged files (a conflict-resolution job),
// - else applies `FIX: remove <file>` from a failing `node verify.mjs` (a check fix),
// - else follows `FAKE: write <file> <text>` lines in the brief (a work job).
// `FAKE: hang` waits until it is killed; `FAKE: hang-once` does so unless resuming.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, dirname, join } from "node:path";

const CREDENTIALS = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "CRANE_RUNNER_TOKEN"];
const HELP = `Options:
  --settings <file-or-json>  Load settings
  --mcp-config <configs...> Load MCP configurations
  --strict-mcp-config       Only use explicit MCP configurations
  --setting-sources <sources> Select sources
`;

const bin = process.argv[1] ?? "claude";
const kind = basename(bin);
const args = process.argv.slice(2);
/** @param {Record<string, unknown>} entry */
const record = (entry) => appendFileSync(join(dirname(bin), "calls.jsonl"), `${JSON.stringify({ kind, pid: process.pid, ...entry })}\n`);
/** @param {string} flag */
const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
/** @param {unknown} message */
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

/** @param {string} cwd @param {string[]} rest */
function git(cwd, ...rest) {
  return spawnSync("git", rest, { cwd, encoding: "utf8" }).stdout.trim();
}

/** How this run was started: where, whether it resumes, and whether it may write. */
function runShape() {
  if (kind === "codex") {
    const resume = args.includes("resume") ? args[args.indexOf("resume") + 1] : undefined;
    return { cwd: after("--cd") ?? process.cwd(), resume, readOnly: after("--sandbox") === "read-only" };
  }
  const mode = after("--permission-mode");
  return { cwd: process.cwd(), resume: after("--resume"), readOnly: mode !== "acceptEdits" && mode !== "auto" };
}

/** @param {string} cwd @param {string[]} files */
function resolveConflicts(cwd, files) {
  for (const file of files) {
    const kept = readFileSync(join(cwd, file), "utf8").split("\n").filter((line) => !/^(<{7}|={7}|>{7})/.test(line));
    writeFileSync(join(cwd, file), kept.join("\n"));
  }
}

/** Remove what a failing `verify.mjs` names; true when it failed. @param {string} cwd */
function fixChecks(cwd) {
  if (!existsSync(join(cwd, "verify.mjs"))) return false;
  const run = spawnSync(process.execPath, ["verify.mjs"], { cwd, encoding: "utf8" });
  if (run.status === 0) return false;
  for (const [, file] of run.stdout.matchAll(/^FIX: remove (\S+)$/gm)) rmSync(join(cwd, file ?? ""), { force: true });
  return true;
}

/** @param {string} cwd @param {string} prompt @returns {string[]} */
function work(cwd, prompt) {
  /** @type {Set<string>} */
  const written = new Set();
  for (const [, file, text] of prompt.matchAll(/^FAKE: write (\S+) (.*)$/gm)) {
    if (!file) continue;
    writeFileSync(join(cwd, file), `${text}\n`);
    written.add(file);
  }
  return [...written];
}

/**
 * Do the job in `cwd`; returns which kind of job it looked like and what it changed.
 * @param {{ cwd: string; readOnly: boolean }} shape
 * @param {string} prompt
 * @returns {{ mode: string; changed: string[] }}
 */
function act(shape, prompt) {
  if (shape.readOnly) return { mode: "read", changed: [] };
  const unmerged = git(shape.cwd, "diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean);
  if (unmerged.length) {
    resolveConflicts(shape.cwd, unmerged);
    return { mode: "resolve", changed: unmerged };
  }
  if (fixChecks(shape.cwd)) return { mode: "fix", changed: ["b.flag"] };
  // A merge job (the container's merges/<job> directory) briefs the agent on the task too, but only checks the merge.
  if (/[/\\]merges[/\\]/.test(shape.cwd)) return { mode: "check", changed: [] };
  return { mode: "work", changed: work(shape.cwd, prompt) };
}

/** @param {string} summary @param {string[]} changed */
function report(summary, changed) {
  const completion = { status: "completed", reason: "Did what the brief asked", evidence: `Changed ${changed.join(", ") || "nothing"}` };
  return `Done.\n\n\`\`\`crane-report\n${JSON.stringify({ summary, completion, findings: [], changedFiles: changed, visualReview: { required: false, reason: "No UI changed" } })}\n\`\`\``;
}

/** @param {string} session @param {string} summary @param {string[]} changed */
function finish(session, summary, changed) {
  if (kind === "codex") {
    say({ type: "item.completed", item: { id: "i1", type: "file_change", changes: changed.map((path) => ({ path, kind: "update" })) } });
    say({ type: "item.completed", item: { id: "i2", type: "agent_message", text: report(summary, changed) } });
    say({ type: "turn.completed", usage: { input_tokens: 2000, cached_input_tokens: 500, output_tokens: 120 } });
    return;
  }
  say({ type: "assistant", session_id: session, message: { content: [{ type: "tool_use", id: "tu1", name: "Read", input: { file_path: "README.md" } }] } });
  say({ type: "user", session_id: session, message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "start" }] } });
  say({
    type: "result", subtype: "success", session_id: session, total_cost_usd: 0.42, num_turns: 2,
    usage: { input_tokens: 1200, output_tokens: 80 }, result: report(summary, changed),
  });
}

function run() {
  const prompt = readFileSync(0, "utf8");
  const shape = runShape();
  const credentials = CREDENTIALS.filter((name) => process.env[name]);
  const session = shape.resume ?? `${kind}-session-${process.pid}`;
  if (kind === "codex") say({ type: "thread.started", thread_id: session });
  else say({ type: "system", subtype: "init", session_id: session, model: "fake" });
  // `hang` goes silent at once; `hang-once` does its work first, so a resumed run finds it in the kept worktree.
  const hang = !shape.readOnly && (/^FAKE: hang$/m.test(prompt) || (!shape.resume && /^FAKE: hang-once$/m.test(prompt)));
  const done = /^FAKE: hang$/m.test(prompt) ? { mode: "work", changed: [] } : act(shape, prompt);
  const { mode, changed } = hang ? { mode: "hang", changed: done.changed } : done;
  record({ run: true, cwd: shape.cwd, resume: shape.resume ?? null, readOnly: shape.readOnly, mode, credentials, home: process.env.HOME, argv: args });
  if (hang) {
    setInterval(() => {}, 60_000);
    return;
  }
  finish(session, `${kind} ${mode} with credentials: ${credentials.join(", ") || "none"}`, changed);
}

if (args[0] === "--version" || args[0] === "--help") {
  record({ probe: args[0] });
  console.log(args[0] === "--help" ? HELP : `9.9.9 (fake ${kind})`);
} else {
  run();
}
