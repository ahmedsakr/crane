import type { CommandAccess, Task } from "@crane/contracts";

export const KIND_BRIEF: Record<Task["kind"], string> = {
  maintenance:
    "This is a maintenance task. Keep the codebase healthy: find the real cause, prefer the smallest correct fix, and call out risk.",
  repo_feature:
    "This is a feature research task for the target repository. Understand how the codebase is shaped today, then work out how the feature should fit into it.",
  factory_feature:
    "This is a factory feature task. The target repository is Crane itself, the software factory you are running inside. Improve the factory with the same care you would give any production codebase.",
};

export const AUTONOMY_BRIEF: Record<Task["autonomy"], string> = {
  observe:
    "You are in investigate-only mode. Do not modify, create, or delete files. Read, search, and run read-only commands only. Your output is the report.",
  propose:
    "You may change files. You are working in an isolated git worktree on your own branch, so edits cannot affect the operator's checkout. Commit your work with clear messages. The operator will review the branch before anything is merged.",
  act: "You may change files. You are working in an isolated git worktree on your own branch. Commit your work with clear messages. Never push, and never touch the default branch.",
};

/**
 * Said once per prompt, here and in `REFUSAL_IS_FINAL`. Crane checks the
 * resolved files for markers itself (`merge-conflicts.ts`), so a refused scan
 * only needs reporting.
 */
const MARKER_SCAN_REFUSED =
  "If a conflict-marker scan is refused, report it as unavailable; Crane checks for markers itself.";

export const BLOCKED_BRIEF =
  `Some commands are not allowed. If one is blocked, don't hunt for a workaround that does the same thing: say what you needed it for, carry on without it if you can, and mention it in your report. Do not retry the blocked operation through a script, node, Python, another shell, a rewritten command, or an equivalent native-tool call such as Grep, Glob, or Read. This applies across editing, validation, resumed, and fresh sessions. A refused compound command does not mean compound commands in general need approval; do not guess which part was denied or repackage it to get past the refusal. ${MARKER_SCAN_REFUSED} Crane shows the operator every blocked command so they can allow it for next time.`;

const VALIDATION_GAPS =
  "If a blocked command prevents an end-to-end check, state that the check remains incomplete in your final report; passing unit tests do not complete it. Include the blocked command's purpose and any remaining validation in the report even if you can finish the code changes.";

/**
 * Validation rules for Claude Code runs with the check handle, which records
 * each check's exit code and flags results made stale by later edits. Crane
 * runs the whitespace check on the candidate itself (`whitespace-check.ts`).
 */
export const HANDLE_VALIDATION_BRIEF =
  `Report validation from the handle's recorded outcomes: which checks passed, failed, were blocked, or were not run. Finish relevant edits before starting a check, and chain prerequisite builds with &&. ${VALIDATION_GAPS}`;

/** Validation rules for runs without the check handle (Codex, investigate-only), whose evidence is the exit status. */
export const VALIDATION_BRIEF =
  `Report validation accurately: say which checks passed, failed, were blocked, or were not run. Only a check's own process exit status shows that it passed, not a successful tool call, passing test counts, or output filtered through a pipeline; without one, report the outcome as unknown. Finish relevant edits before starting a check, chain prerequisite builds with &&, and rerun affected checks after further edits. ${VALIDATION_GAPS}`;

export function validationBrief(checkHandle: string | undefined): string {
  return checkHandle ? HANDLE_VALIDATION_BRIEF : VALIDATION_BRIEF;
}

/**
 * For Claude Code, whose Bash tool reports no exit code: run checks through
 * Crane's check handle (`check-handle.ts`), which records one, instead of
 * redirecting output and polling log files. `command` starts the handle.
 */
export function checkHandleBrief(command: string | undefined): string {
  if (!command) return "";
  return [
    `From the worktree root, run builds, typechecks, and tests with \`${command} run <name> -- <command>\`, one short name per active check; it prints a pass line or a failure digest with the full log path.`,
    `For background checks use \`${command} wait <name>\` (300 seconds by default, at most 540 with \`--timeout <seconds>\`). Exit 75 means it is still running, so wait again; exit 70 means the runner was lost, so report the outcome as unknown; otherwise it returns the check's exit code.`,
    "Crane appends the recorded outcomes to your report and flags stale ones, so rerun affected checks after edits.",
  ].join(" ");
}

export const FILE_EDIT_BRIEF =
  "When file changes are authorized, use your native file-editing tools (such as Edit, Write, or apply_patch). Avoid shell heredocs for file edits, which can trigger shell security checks; a denied command is still subject to the blocked-command instructions.";

/** Crane's own capture command, for runs on the factory repository only. */
export const FACTORY_SCREENSHOT_COMMAND =
  "In Crane, use `npm run build -w web && npm run screenshot -- ...`, starting captures only after the build succeeds and rebuilding after UI changes.";

const SCREENSHOT_CAPTURE =
  "If you built or changed UI, capture the finished UI with the repository's screenshot or browser tools after its build succeeds, inspect the images, and attach them in the report's screenshots array: changed views at wide, short, and phone sizes, captioned with view and viewport. Save up to 12 PNG, JPEG, or WebP files of at most 10 MiB under an ignored worktree directory such as .crane/screenshots, report worktree-relative paths, and don't commit them. Screenshot instructions do not authorize writes in investigate-only mode or bypassing sandbox restrictions.";

const SCREENSHOT_REST = [
  'Report UI work as "visualReview": { "required": true, "reason": "..." } even after inspecting screenshots yourself; use required: false only when no UI was built or changed. Your screenshots do not record an inspection decision: only an operator can, and a waiver does not mean inspection occurred.',
  "When your environment is known to block local servers or browsers (including Codex's no-network sandbox), defer capture directly without attempting it, and never substitute mockups or claim capture succeeded. Always disclose missing visual inspection: put remaining capture steps in visualReview.captureInstructions as plain text, with the changed routes and states, exact build and screenshot commands, interactions, wide, short, and phone sizes, and what to inspect. Passing typecheck, tests, or review and merge checks does not complete visual validation.",
];

/**
 * Coverage, pre-approval waivers and checklist labels are in the user
 * prompt's visual-decision context (`visualDecisionBrief`), not repeated here.
 */
export function screenshotBrief(isFactory: boolean): string {
  const capture = isFactory ? `${SCREENSHOT_CAPTURE} ${FACTORY_SCREENSHOT_COMMAND}` : SCREENSHOT_CAPTURE;
  return [capture, ...SCREENSHOT_REST].join("\n\n");
}

/**
 * For agents in a sandbox with no network (Codex). On Linux, Codex enforces
 * "no network" with a seccomp filter that also refuses calls like `listen`,
 * `shutdown` and `getsockopt` on local sockets. Node gives child processes
 * socketpairs for piped stdio, so some subprocesses fail (`spawnSync git EPERM`)
 * or lose their output, and nothing can serve a page. None of that is the
 * agent's code, and the sandbox must stay as it is, so the agent is told what
 * to expect and to report those checks as blocked rather than bend the work to
 * get them passing.
 */
export const SANDBOX_BRIEF =
  'Your sandbox has no network, and it also refuses some local operations that have nothing to do with your change. Expect these to fail with EPERM or "operation not permitted": listening on a port, even on localhost, so dev servers, browsers, and screenshot tools can\'t run; and some child processes started with piped stdin or stdout, such as `spawnSync` or `execFileSync` with default stdio, or a test runner that runs each file in its own process (it then shows only per-file results). When a check fails this way, don\'t change tests, scripts, or code to get around the sandbox. Run the narrowest check that does work, such as a single test file run directly, and list the blocked check in your report as not run, with its error, so the operator can run it outside the sandbox.';

/**
 * For agents whose sandbox can't write to git (Codex): the worktree's git
 * directory lives outside it. Crane commits what they leave behind instead.
 */
export const SANDBOXED_AUTONOMY_BRIEF: Record<Task["autonomy"], string> = {
  ...AUTONOMY_BRIEF,
  propose:
    "You may change files. You are working in an isolated git worktree on your own branch, so edits cannot affect the operator's checkout. Leave your changes in the working tree: Crane commits them to the branch when you finish. Your sandbox can't write to git, so don't try to commit. The operator will review the branch before anything is merged.",
  act: "You may change files. You are working in an isolated git worktree on your own branch. Leave your changes in the working tree: Crane commits them to the branch when you finish. Your sandbox can't write to git, so don't try to commit, and never push.",
};

/** Only Claude Code supplies command access; sandboxed drivers keep their existing brief. */
export function blockedBrief(opts: { commandAccess?: CommandAccess; sandboxed?: boolean; inspect?: boolean }): string {
  if (opts.sandboxed || opts.commandAccess === undefined) return BLOCKED_BRIEF;
  if (opts.inspect && opts.commandAccess !== "listed") return INSPECTION_BRIEF;
  if (opts.commandAccess === "most") return MOST_COMMANDS_BRIEF;
  if (opts.commandAccess === "auto") return AUTO_MODE_BRIEF;
  return BLOCKED_BRIEF + " Crane's command guard also refuses operator actions and shared-branch changes.";
}

const GUARD_REFUSES =
  "Most commands are allowed in this worktree. Crane's command guard refuses dangerous ones: pushing, merging, moving shared branches, touching anything outside the worktree except permitted temporary files, operator actions such as approving tasks, publishing or deploying without an operator rule, privilege escalation, credentials, and changes to agent settings or hooks.";

const REFUSAL_IS_FINAL =
  `don't retry it rewritten, through a script, another interpreter or shell, or an equivalent native-tool call. Say what you needed it for, continue independent work where possible, and mention the refusal in your report. This applies across editing, validation, resumed, and fresh sessions. Do not guess which part of a refused compound command was denied or repackage it to get past the refusal. ${MARKER_SCAN_REFUSED}`;

const MOST_COMMANDS_BRIEF = `${GUARD_REFUSES} A guard refusal is final for this run: ${REFUSAL_IS_FINAL} Only the operator can allow outward-facing commands for a later run; hard guard refusals cannot be allowed.`;

const AUTO_MODE_BRIEF = `${GUARD_REFUSES} Claude Code's auto mode also reviews the commands the guard and the allowed rules leave undecided, and blocks ones that don't fit the task. An auto-mode block is final just like a guard refusal: ${REFUSAL_IS_FINAL} Only the operator can allow a blocked command for a later run; hard guard refusals cannot be allowed.`;

const INSPECTION_BRIEF = `You are inspecting the operator's checkout. Read-only inspection commands on Crane's positive list are allowed, including find, sed -n, read-only awk and Git queries, and pipelines of read-only commands. Everything else stays blocked unless the existing read-only allowlist or an operator rule permits it. Never modify files; Edit and Write remain denied. Claude Code's auto mode is not used for investigate-only runs. A guard refusal is final for this run: ${REFUSAL_IS_FINAL}`;
