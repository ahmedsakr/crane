import type { CommandEvidence, EventType, SendBack, TaskEvent } from "@crane/contracts";
import { actorSnapshot } from "@crane/backend-runtime";
import type { Store } from "../store.js";
import { toEvent, type Row } from "./rows.js";
import { now } from "./shared.js";

/**
 * Operator events record who made them, as a snapshot of the current actor.
 * Callers that pass their own `actor` keep it; events with no actor in
 * context, such as schedules firing, stay unattributed.
 */
function attributed(type: EventType, data: Record<string, unknown> | null | undefined) {
  if (type !== "operator" || (data && "actor" in data)) return data;
  const actor = actorSnapshot();
  return actor ? { ...data, actor } : data;
}

export function addEvent(store: Store, taskId: string, type: EventType, message: string, rawData?: Record<string, unknown> | null): TaskEvent {
  const data = attributed(type, rawData);
  const ts = now();
  const info = store.db
    .prepare("INSERT INTO events(task_id, ts, type, message, data) VALUES(?, ?, ?, ?, ?)")
    .run(taskId, ts, type, message, data ? JSON.stringify(data) : null);
  return { id: Number(info.lastInsertRowid), taskId, ts, type, message, data: data ?? null };
}

export function listEvents(store: Store, taskId: string, afterId = 0): TaskEvent[] {
  return (
    store.db.prepare("SELECT * FROM events WHERE task_id = ? AND id > ? ORDER BY id ASC").all(taskId, afterId) as Row[]
  ).map(toEvent);
}

/** Bound the refusal history independently of noisy tool and command events. */
export function priorRefusals(store: Store, taskId: string): TaskEvent[] {
  return (store.db.prepare(
    "SELECT * FROM events WHERE task_id = ? AND type = 'blocked' ORDER BY id DESC LIMIT 40",
  ).all(taskId) as Row[]).reverse().map(toEvent);
}

/**
 * What the operator last sent the task back with, while it still applies: from
 * the send-back until the task is next ready for review. Null otherwise.
 */
export function pendingSendBack(store: Store, taskId: string): SendBack | null {
  const row = store.db.prepare(`
    SELECT json_extract(data, '$.sendBack') AS sendBack FROM events
    WHERE task_id = ? AND type = 'operator' AND json_extract(data, '$.sendBack') IS NOT NULL
      AND id > COALESCE((SELECT MAX(id) FROM events WHERE task_id = ? AND type = 'status'
        AND json_extract(data, '$.status') = 'needs_review'), 0)
    ORDER BY id DESC LIMIT 1`).get(taskId, taskId) as { sendBack: string } | undefined;
  return row ? JSON.parse(row.sendBack) as SendBack : null;
}

/** Latest lifecycle event per command, bounded for the next agent's prompt. */
export function commandEvidence(store: Store, taskId: string): CommandEvidence[] {
  const rows = store.db.prepare(`
    SELECT e.data,
      CASE WHEN j.id IS NOT NULL THEN 'job:' || j.id WHEN r.id IS NOT NULL THEN 'run:' || r.id END AS run_key,
      CASE WHEN j.id IS NOT NULL THEN json_extract(j.result, '$.outcome') ELSE r.outcome END AS run_outcome
    FROM events e
      LEFT JOIN runs r ON r.task_id = e.task_id AND r.id = json_extract(e.data, '$.agentRunId')
      LEFT JOIN runner_jobs j ON j.task_id = e.task_id AND j.id = json_extract(e.data, '$.runnerJob')
    WHERE e.task_id = ? AND e.type = 'tool' AND json_extract(e.data, '$.command.commandId') IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM events later WHERE later.task_id = e.task_id AND later.id > e.id
          AND json_extract(later.data, '$.command.commandId') = json_extract(e.data, '$.command.commandId')
      )
    ORDER BY e.id DESC LIMIT 40
  `).all(taskId) as Row[];
  return rows.reverse().map((r) => {
    const { command } = JSON.parse(r.data as string) as { command: CommandEvidence };
    return {
      ...command,
      run: typeof r.run_key === "string" ? { id: r.run_key, succeeded: r.run_outcome === "succeeded" } : undefined,
    };
  });
}

/** A lost stream is not proof that its command failed (or even stopped). */
export function closeUnresolvedCommands(store: Store, taskId?: string) {
  const rows = store.db.prepare(`
    SELECT e.task_id, e.data FROM events e
    WHERE e.type = 'tool' AND json_extract(e.data, '$.command.status') = 'running'
      AND (? IS NULL OR e.task_id = ?)
      AND NOT EXISTS (
        SELECT 1 FROM events later WHERE later.task_id = e.task_id AND later.id > e.id
          AND json_extract(later.data, '$.command.commandId') = json_extract(e.data, '$.command.commandId')
      )
  `).all(taskId ?? null, taskId ?? null) as Row[];
  for (const r of rows) {
    const { command, agentRunId, runnerJob } = JSON.parse(r.data as string) as {
      command: CommandEvidence; agentRunId?: number; runnerJob?: string;
    };
    store.addEvent(r.task_id as string, "tool", "Command outcome unknown after the agent stream stopped", {
      tool: "shell", agentRunId, runnerJob, command: { ...command, status: "unknown", exitCode: null },
    });
  }
}

/** Events across every task, for the live factory feed. */
export function eventsSince(store: Store, afterId: number, limit = 200): TaskEvent[] {
  return (store.db.prepare("SELECT * FROM events WHERE id > ? ORDER BY id ASC LIMIT ?").all(afterId, limit) as Row[]).map(
    toEvent,
  );
}

export function latestEventId(store: Store): number {
  const r = store.db.prepare("SELECT MAX(id) AS id FROM events").get() as Row;
  return (r.id as number) ?? 0;
}
