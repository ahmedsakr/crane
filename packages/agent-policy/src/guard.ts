import { ALWAYS_DENIED } from "./denied.js";
import { isAllowed, ruleForCommand, splitCommand } from "./permissions.js";
import { candidates, executable, scanCommands, shellInspectionText, type ScannedCommand, type TokenizedCommand } from "./guard-shell.js";
import { credentialPath, resolvePath, within, writeCategory, writeTargets } from "./guard-paths.js";
import { sharedGit } from "./guard-git.js";
import { readOnlyInspection } from "./guard-inspect.js";
import { operatorCli, operatorHttp } from "./guard-operator.js";
import { concealedCode, GUARD_REASONS, machineCategory, outwardCategory, sendsEnvironment } from "./guard-rules.js";
import { checkRewrite, type CheckRoute } from "./guard-checks.js";
import type { GuardCategory, GuardContext, GuardVerdict } from "./guard-types.js";

export type { GuardCategory, GuardContext, GuardVerdict } from "./guard-types.js";
export type { CheckRoute } from "./guard-checks.js";

function denied(category: GuardCategory, rules: string[] = [], overridable = false): GuardVerdict {
  return { decision: "deny", category, reason: GUARD_REASONS[category], rules, overridable };
}

function hardCommand(part: TokenizedCommand, ctx: GuardContext): GuardCategory | null {
  const command = [executable(part.words[0] ?? ""), ...part.words.slice(1)].join(" ");
  if (isAllowed(ALWAYS_DENIED, "Bash", { command })) return "deny-list";
  if (executable(part.words[0] ?? "") === "git" && sharedGit(part, ctx)) return "shared-git";
  if (operatorCli(part.words) || operatorHttp(part.words)) return "operator-actions";
  const machine = machineCategory(part.words);
  if (machine) return machine;
  for (const target of writeTargets(part.tokens)) {
    const category = writeCategory(target, part.cwd, ctx);
    if (category) return category;
  }
  return null;
}

function hardBash(raw: string, parts: ScannedCommand[], ctx: GuardContext): GuardCategory | null {
  if (splitCommand(raw).some((command) => isAllowed(ALWAYS_DENIED, "Bash", { command }))) return "deny-list";
  if (raw.includes("crane.db")) return "operator-actions";
  for (const part of parts) {
    for (const target of part.redirects) {
      if (target === "/dev/null") continue;
      const category = writeCategory(target, part.cwd, ctx);
      if (category) return category;
    }
    for (const candidate of candidates(part)) {
      const category = hardCommand(candidate, ctx);
      if (category) return category;
    }
  }
  if (parts.some((part) => part.words.some((word) => credentialPath(word, part, ctx))) || sendsEnvironment(parts)) return "credentials";
  if (concealedCode(raw, parts)) return "remote-code";
  return null;
}

function outwardBash(raw: string, parts: TokenizedCommand[], ctx: GuardContext): GuardVerdict | null {
  const rules: string[] = [];
  let blocked: GuardCategory | null = null;
  // Keep allowed parent commands intact, including quoted shell arguments.
  const unchecked = ctx.allowed.length
    ? scanCommands(splitCommand(raw).filter((command) => !isAllowed(ctx.allowed, "Bash", { command })).join("\n"), ctx)
    : parts;
  for (const part of unchecked) {
    for (const candidate of candidates(part)) {
      const category = outwardCategory(candidate.words);
      if (!category || isAllowed(ctx.allowed, "Bash", { command: candidate.text })) continue;
      blocked ??= category;
      const rule = ruleForCommand(candidate.text);
      if (rule && !rules.includes(rule)) rules.push(rule);
    }
  }
  return blocked ? denied(blocked, rules, true) : null;
}

function fileTool(tool: string, input: Record<string, unknown>, ctx: GuardContext): GuardVerdict | null {
  if (!["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(tool)) return null;
  const file = input.file_path ?? input.notebook_path;
  if (typeof file !== "string") return null;
  const category = writeCategory(file, ctx.worktree, ctx);
  if (category === "agent-config") return denied(category);
  const path = resolvePath(file, ctx.worktree, ctx);
  if (!path || !within(path, ctx.worktree)) return denied("outside-worktree");
  return null;
}

/**
 * Best-effort protection against mistakes and prompt injection, not a shell
 * interpreter or an adversarial sandbox: it cannot resolve symlinks or inspect
 * arbitrary programs. Raw text is scanned even when it is data, except for
 * proven literal message arguments to a direct git commit.
 */
export function classifyToolCall(call: { tool: string; input: Record<string, unknown> }, ctx: GuardContext): GuardVerdict {
  const pass: GuardVerdict = { decision: "pass", category: null, reason: "Crane's command guard found no blocked operation.", rules: [], overridable: false };
  if (call.tool !== "Bash") return fileTool(call.tool, call.input, ctx) ?? pass;
  const raw = shellInspectionText(typeof call.input.command === "string" ? call.input.command : "");
  const inspect = ctx.profile === "inspect" && ctx.access !== "listed" && readOnlyInspection(raw, ctx);
  // The positive grammar has no cd or subshells. Every stage of an approved
  // pipeline therefore starts in the checkout, including Git after a pipe.
  const parts = scanCommands(raw, ctx).map((part) => inspect ? { ...part, cwd: ctx.worktree } : part);
  const hard = hardBash(raw, parts, ctx);
  if (hard) return denied(hard);
  if (ctx.access === "listed") return pass;
  const outward = outwardBash(raw, parts, ctx);
  if (outward) return outward;
  if (ctx.profile === "inspect") return inspect ? { ...pass, decision: "allow" } : pass;
  if (ctx.access === "auto") return pass;
  return { ...pass, decision: "allow" };
}

/**
 * The check-handle command to run instead of this Bash call, or null. Only for
 * "Most commands" worktree and job runs, where the hook's allow already skips
 * the allowlist, and only when the original call and its replacement both
 * classify as allow. Listed and auto runs keep Claude Code's own rules, which
 * would judge the replacement rather than the call; nothing refused today is
 * rewritten, and the rewrite never widens what runs.
 */
export function checkRoute(call: { tool: string; input: Record<string, unknown> }, ctx: GuardContext): CheckRoute | null {
  if (call.tool !== "Bash" || ctx.access !== "most" || ctx.profile === "inspect") return null;
  const command = typeof call.input.command === "string" ? call.input.command : "";
  const route = checkRewrite(command, ctx);
  if (!route) return null;
  if (classifyToolCall(call, ctx).decision !== "allow") return null;
  if (classifyToolCall({ tool: "Bash", input: { command: route.command } }, ctx).decision !== "allow") return null;
  return route;
}
