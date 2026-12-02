import { existsSync } from "node:fs";
import { failedReviewChecks, failureExcerpt, type SendBack, type Task } from "@crane/contracts";
import type { Store } from "@crane/storage";
import { git } from "@crane/backend-runtime";
import { claimDecision, needTask, requireStatus } from "./tasks.js";

/** The longest note an operator may send back with. */
const MAX_NOTE = 10_000;
/** Each failed check's excerpt is kept short: the event and every prompt until review carry it. */
const EXCERPT_LIMIT = 8_000;

/**
 * Send a task waiting for review back to its agent on the same branch and
 * worktree, with the operator's note and the review checks that failed on the
 * branch's latest commit. It queues again and starts a fresh agent session,
 * briefed on both, then comes back for review as usual. Nothing on the branch
 * is thrown away, unlike a retry, which starts over from the default branch.
 */
export async function sendBack(store: Store, id: string, note?: string): Promise<Task> {
  const m = needTask(store, id);
  const inReview = { from: ["needs_review" as const], waiting: "waiting for review" };
  requireStatus(m, inReview.from, inReview.waiting);
  const text = checkNote(note);
  const branch = workingBranch(m);
  const commit = await branchHead(store, m, branch);
  const failures = commit ? failedReviewChecks(m.report?.validation ?? [], commit) : [];
  if (!text && !failures.length) {
    throw new Error("No review check failed on the branch's latest commit, so say what the agent should change");
  }
  const sent: SendBack = {
    note: text,
    commit,
    failures: failures.map((r) => ({ command: r.command!, exitCode: r.exitCode, logs: failureExcerpt(r.logs, EXCERPT_LIMIT) })),
  };
  const checks = failures.length ? ` with ${failures.map((r) => r.command).join(", ")}` : "";
  claimDecision(store, m.id, {
    ...inReview,
    event: text ? `Sent back: ${text}` : "Sent back",
    eventData: { sendBack: sent },
    to: "queued",
    message: `Sent back to its agent on ${branch}${checks}`,
  }, () => store.updateTask(m.id, {
    // A candidate checkpoint would skip the agent, and the old session's last word was its report.
    reviewCheckpoint: null, sessionId: null, agentId: null, finishedAt: null,
  }));
  return needTask(store, id);
}

function checkNote(note: unknown): string {
  if (note === undefined || note === null) return "";
  if (typeof note !== "string") throw new Error("Note must be text");
  const text = note.trim();
  if (text.length > MAX_NOTE) throw new Error(`Keep the note to ${MAX_NOTE} characters`);
  return text;
}

/** The branch the agent picks back up. Its worktree must still be there, holding any uncommitted state. */
function workingBranch(m: Task): string {
  if (m.autonomy === "observe" || !m.branch) {
    throw new Error(`Task ${m.id} has no branch to send back. Start a follow-up or retry it instead`);
  }
  if (!m.worktree || !existsSync(m.worktree)) {
    throw new Error(`Task ${m.id}'s worktree is gone, so its agent can't pick the branch back up. Retry it instead`);
  }
  return m.branch;
}

/** The branch's current commit, or null if git can't read it. Then no check results can be matched to it. */
async function branchHead(store: Store, m: Task, branch: string): Promise<string | null> {
  const repo = m.repoId ? store.getRepo(m.repoId) : null;
  if (!repo) throw new Error(`Task ${m.id} has no repo`);
  try {
    return await git(repo.path, "rev-parse", `refs/heads/${branch}^{commit}`);
  } catch {
    return null;
  }
}
