import { useId, useState } from "react";
import type { Task } from "@crane/contracts";
import { api } from "../../lib/api";
import { Sheet, SheetBody, SheetFoot, SheetHead } from "../../components/Sheet";
import type { TaskActions } from "./task-actions";
import { sendBackChecks } from "./task-view";

function checksText(checks: string[]): string {
  if (!checks.length) return "No review check failed, so tell the agent what to change.";
  const list = checks.map((c) => `“${c}”`).join(", ");
  return `The agent also gets the output of the review ${checks.length === 1 ? "check" : "checks"} that failed: ${list}.`;
}

/** Send a task in review back to its agent on the same branch, with an optional note. */
export function SendBackSheet({ task, actions, onClose }: { task: Task; actions: TaskActions; onClose: () => void }) {
  const [note, setNote] = useState("");
  const form = useId();
  const checks = sendBackChecks(task);
  const needsNote = checks.length === 0;
  const send = () => actions.run("send-back", () => api.sendBack(task.id, note.trim() || undefined),
    "Sent back. Its agent picks the branch back up.", onClose);
  return (
    <Sheet onClose={onClose}>
      <SheetHead title="Send back" subtitle={task.title} />
      <SheetBody>
        <form id={form} className="sheet-fields" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <p>The agent keeps the work on {task.branch} and picks it back up in a fresh session. The task comes back for your review when it finishes.</p>
          <label className="tuning-field">
            {needsNote ? "What should change?" : "What should change? (optional)"}
            <textarea className="input" rows={5} required={needsNote} maxLength={10000} value={note}
              onChange={(e) => setNote(e.target.value)} placeholder="Point at the failing test, or describe what to fix…" />
          </label>
          <p className="muted">{checksText(checks)}</p>
        </form>
      </SheetBody>
      <SheetFoot>
        <button className="btn btn-primary" form={form} disabled={actions.busy || (needsNote && !note.trim())}>
          {actions.busy ? "Sending…" : "Send back"}
        </button>
      </SheetFoot>
    </Sheet>
  );
}
