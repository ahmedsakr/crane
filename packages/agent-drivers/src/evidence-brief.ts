import type { CommandEvidence } from "@crane/contracts";
import { safeEvidenceText } from "./command-evidence.js";

const packageCheck = /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:[\w-]+:)*(?:build|typecheck|test)(?=$|[\s:;&|])/;
const nativeCheck = /^(?:(?:npx|pnpm exec|yarn exec|bunx)\s+)?(?:tsc|jest|vitest|pytest|go\s+(?:build|test)|cargo\s+(?:build|check|test)|make\s+(?:build|typecheck|test))(?=$|[\s;&|])/;
const nodeCheck = /^(?:node|(?:npx\s+)?tsx)\s+[^;&|\n]*(?:--test(?=[\s=]|$)|\.(?:test|spec)\.[cm]?[jt]sx?(?=[\s'"]|$)|\bcheck-handle\.js['"]?\s+run\b)/;

function checkLike(command: string, checks: readonly string[]): boolean {
  const text = command.trim();
  return checks.some((check) => check.trim() === text) || packageCheck.test(text) ||
    nativeCheck.test(text) || nodeCheck.test(text);
}

function unsettled(command: CommandEvidence): boolean {
  return command.status === "running" || command.status === "interrupted" ||
    (command.status === "unknown" && !command.returned);
}

function runKey(command: CommandEvidence): string {
  if (command.run) return command.run.id;
  // Legacy records can still be grouped by the tracker UUID before the colon.
  return command.commandId.split(":", 1)[0]!;
}

export function promptCommands(
  evidence: readonly CommandEvidence[], checks: readonly string[], resume: boolean,
): CommandEvidence[] {
  const newest = [...evidence].reverse().filter((entry) =>
    typeof entry.commandId === "string" && typeof entry.command === "string" && entry.command.length > 0);
  if (resume) return newest;
  const unfinished = newest.find((entry) => entry.run ? !entry.run.succeeded : unsettled(entry));
  return newest.filter((entry) => (unfinished && runKey(entry) === runKey(unfinished)) ||
    (!unsettled(entry) && checkLike(entry.command, checks)));
}

export function compactCommands(newest: readonly CommandEvidence[]) {
  const records = new Map<string | CommandEvidence, ReturnType<typeof commandRecord>>();
  for (const entry of newest) {
    // A truncated source command may have a different unseen suffix.
    const key = entry.truncated ? entry : entry.command;
    const existing = records.get(key);
    if (existing) {
      existing.count++;
      existing.unsettled += Number(unsettled(entry));
    } else {
      records.set(key, commandRecord(entry));
    }
  }
  return records.values();
}

function commandRecord(entry: CommandEvidence) {
  const split = entry.commandId.indexOf(":");
  const id = split === -1 ? entry.commandId.slice(-20) : entry.commandId.slice(0, 8) + ":" + entry.commandId.slice(split + 1).slice(-12);
  const command = safeEvidenceText(entry.command, 2000);
  return {
    id: safeEvidenceText(id, 21).text, command: command.text, status: entry.status, exitCode: entry.exitCode,
    count: 1, unsettled: Number(unsettled(entry)), truncated: entry.truncated || command.truncated,
  };
}

/** The cap includes the heading, guidance, serialized records and separators. */
export function boundedEvidenceBrief(header: string, records: Iterable<object>, budget: number): string {
  if (header.length > budget) return "";
  let brief = header;
  for (const record of records) {
    const line = "\n\n" + JSON.stringify(record);
    if (brief.length + line.length > budget) break;
    brief += line;
  }
  return brief === header ? "" : brief;
}
