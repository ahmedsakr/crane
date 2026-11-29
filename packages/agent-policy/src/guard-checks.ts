import type { GuardContext } from "./guard-types.js";

/**
 * Routing a configured check through Crane's check handle. Agents often run a
 * repo's check (`npm test`) straight in Bash, piped through `tail` or `grep`,
 * which floods their context and loses the exit code. When a Bash call is
 * exactly one of the run's configured checks, optionally followed by `2>&1`
 * and output filters, the hook runs `<handle> run <name> -- '<check>'` instead.
 *
 * The match is deliberately narrow: anything else in the command (a `;`, `&&`,
 * a redirect, `$(...)`, an unknown filter or an unusual argument) leaves the
 * call exactly as it was. The filters are dropped, so their arguments never
 * run; the check itself runs as one quoted argument the handle hands to a shell.
 */

/** `tail -20`, `head -n 5`, `grep -E 'fail|ok'`: plain words and simple quoted strings only. */
const FILTER_ARG = String.raw`(?:[A-Za-z0-9_.,:=+/@%-]+|'[^'\n]*'|"[^"$\x60\\\n]*")`;
const FILTER = String.raw`\s*\|\s*(?:tail|head|grep|egrep|fgrep)(?:[ \t]+${FILTER_ARG})*`;
const SUFFIX = new RegExp(String.raw`^(?:[ \t]+2>&1)?(?:${FILTER})*[ \t]*$`);

/** Names the handle accepts (`CHECK_NAME` in agent-drivers' `check-results.ts`). */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RUNNERS = new Set(["npm", "npx", "pnpm", "yarn", "bun", "run"]);

/** A short, stable record name: `npm run typecheck` → `typecheck`, `npm test` → `test`. */
export function checkName(check: string): string {
  const words = check.trim().split(/\s+/);
  while (words.length > 1 && RUNNERS.has(words[0]!)) words.shift();
  const name = words.join("-").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 48).replace(/[-.]+$/, "");
  return NAME.test(name) ? name : "check";
}

function quote(arg: string): string {
  return `'${arg.replaceAll("'", `'\\''`)}'`;
}

/** The configured check this command runs, if it is exactly that check plus output filters. */
export function matchedCheck(command: string, checks: readonly string[]): string | null {
  const raw = command.trim();
  if (raw.includes("\n")) return null;
  // The longest check first, so `npm run test:unit` never matches as `npm run test`.
  for (const check of [...checks].map((c) => c.trim()).filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (!raw.startsWith(check)) continue;
    const rest = raw.slice(check.length);
    if (rest && !/^[ \t|]/.test(rest)) continue;
    if (SUFFIX.test(rest)) return check;
  }
  return null;
}

export interface CheckRoute {
  check: string;
  name: string;
  command: string;
}

/**
 * The check-handle command that replaces this Bash call, or null. Only the
 * classifier's caller decides whether the rewrite applies (`checkRoute` in
 * `guard.ts`), after classifying both the original and the replacement.
 */
export function checkRewrite(command: string, ctx: GuardContext): CheckRoute | null {
  if (!ctx.checkHandle || !ctx.checks?.length) return null;
  const checks = ctx.checks.map((c) => c.trim());
  const check = matchedCheck(command, checks);
  if (!check) return null;
  const sameName = checks.filter((c) => checkName(c) === checkName(check)).length > 1;
  const name = sameName ? `${checkName(check).slice(0, 56)}-${checks.indexOf(check) + 1}` : checkName(check);
  return { check, name, command: `${ctx.checkHandle} run ${name} -- ${quote(check)}` };
}
