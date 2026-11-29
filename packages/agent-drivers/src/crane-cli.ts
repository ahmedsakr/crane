import { isAbsolute } from "node:path";

/**
 * The factory CLI's read-only commands that agents may run to investigate
 * tasks: `tasks` lists them, `show` prints one with its report, runs and
 * activity log. Everything else on the CLI changes state or never exits
 * (`watch`), and Crane's command guard refuses state changes regardless.
 */
export const TASK_LOG_COMMANDS = ["tasks", "show"] as const;

// Claude Code matches allow rules against the command text, so the path is
// written unquoted and must not need quoting.
const SHELL_SAFE = /^[\w@%+=:,./-]+$/;

/** Shell words that start the factory's CLI, or null when there is no usable path. */
export function craneCliCommand(path: string | undefined): string | null {
  if (!path || !isAbsolute(path) || !SHELL_SAFE.test(path)) return null;
  return `node ${path}`;
}

/** Narrow allow rules for the read-only commands, never `Bash(node:*)`. */
export function craneCliRules(command: string | null): string[] {
  return command ? TASK_LOG_COMMANDS.map((name) => `Bash(${command} ${name}:*)`) : [];
}

/** How an agent reads Crane's own task records and logs. */
export function craneCliBrief(command: string | null | undefined): string {
  if (!command) return "";
  return [
    `Use the running factory's CLI: \`${command} tasks --all --json\` lists tasks (add \`-n 500\` for more than 50), and \`${command} show <id> --events\` or \`${command} show <id> --json\` reads a task's log.`,
    "Either log mode supports `--type blocked,error`, `--since <eventId>`, `--tail <n>` and `--compact` for one line per event.",
    "Only `tasks` and `show` are allowed. Avoid `npm run crane` and direct database access.",
  ].join(" ");
}
