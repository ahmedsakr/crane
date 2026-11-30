import { randomUUID } from "node:crypto";
import type { CommandEvidence } from "@crane/contracts";
import { sanitizeDiagnosticText } from "@crane/diagnostics";

const COMMAND_LIMIT = 8192;

/** Commands and tool diagnostics, sanitized before they're stored or shown. */
export function safeEvidenceText(raw: string, limit = COMMAND_LIMIT): { text: string; truncated: boolean } {
  return sanitizeDiagnosticText(raw, limit);
}

export function safeCommand(raw: string): Pick<CommandEvidence, "command" | "truncated"> {
  const { text, truncated } = safeEvidenceText(raw);
  return { command: text, truncated };
}

/** A command's line in the activity feed: `label` says how far it got. */
export function commandMessage(label: string, command: CommandEvidence): string {
  return `${label} ${command.command.split("\n")[0]?.slice(0, 120)}${command.exitCode === null ? "" : ` (exit ${command.exitCode})`}`;
}

/** A command's status: completed only when the item says so and exited 0; a nonzero exit always fails. */
function commandStatus(phase: "started" | "completed", itemStatus: unknown, exitCode: number | null): CommandEvidence["status"] {
  if (phase === "started") return "running";
  if (itemStatus === "interrupted") return "interrupted";
  if (itemStatus === "failed" || (exitCode !== null && exitCode !== 0)) return "failed";
  if (itemStatus === "completed" && exitCode === 0) return "completed";
  return "unknown";
}

/** One CLI invocation; item IDs alone can repeat in later sessions/runs. */
export class CommandTracker {
  private invocation = randomUUID();
  private pending = new Map<string, CommandEvidence>();

  constructor(private emit: (evidence: CommandEvidence) => void) {}

  record(
    phase: "started" | "completed", item: Record<string, unknown>, command: string, sessionId: string | null,
    onRecord = this.emit,
  ) {
    const itemId = typeof item.id === "string" ? item.id : null;
    const commandId = `${this.invocation}:${itemId ?? randomUUID()}`;
    const previous = this.pending.get(commandId);
    const exitCode = typeof item.exit_code === "number" && Number.isInteger(item.exit_code) ? item.exit_code : null;
    const status = commandStatus(phase, item.status, exitCode);
    const evidence: CommandEvidence = {
      commandId, itemId, sessionId,
      ...(previous && !command ? { command: previous.command, truncated: previous.truncated } : safeCommand(command)),
      status, exitCode: phase === "started" ? null : exitCode,
      ...(phase === "completed" && status === "unknown" ? { returned: true } : {}),
    };
    if (phase === "started") this.pending.set(commandId, evidence);
    else this.pending.delete(commandId);
    onRecord(evidence);
  }

  close(interrupted: boolean) {
    for (const evidence of this.pending.values()) {
      this.emit({ ...evidence, status: interrupted ? "interrupted" : "unknown", exitCode: null });
    }
    this.pending.clear();
  }
}
