import { shortId } from "@crane/backend-runtime";
import {
  errorMessage,
  validateAfterMergePlan,
  type AfterMergeChange,
  type AfterMergeConfig,
  type AfterMergeEditor,
  type AfterMergePlan,
  type AfterMergeProposal,
  type AfterMergeRun,
  type AfterMergeStep,
  type AfterMergeStepResult,
  type EventActor,
  type Overview,
  type Task,
} from "@crane/contracts";
import type { Store } from "../store.js";
import { getSetting, setSetting } from "./settings.js";
import { now } from "./shared.js";

export type NewAfterMergeProposal = Pick<AfterMergeProposal, "repoId" | "prompt" | "researchTaskId" | "createdBy">;
export type ClaimedAfterMergeRun = AfterMergeRun & { plannedSteps: AfterMergeStep[] };

type RunData = Pick<ClaimedAfterMergeRun, "plannedSteps" | "steps" | "error">;
type LastRun = NonNullable<Overview["repos"][number]["afterMerge"]["lastRun"]>;
type RunRow = LastRun & Pick<AfterMergeRun, "repoId" | "commit" | "queuedAt" | "startedAt"> & { data: string };
type JsonRow = { data: string };
type PendingRun = Pick<AfterMergeRun, "repoId" | "taskId" | "commit"> & { plannedSteps: string };

const RUN_COLUMNS = `id, repo_id AS repoId, task_id AS taskId, commit_sha AS "commit", status,
  queued_at AS queuedAt, started_at AS startedAt, finished_at AS finishedAt, data`;
const RUN_LOG_BYTES = 256 * 1024;

function publicRun({ data, ...run }: RunRow): AfterMergeRun {
  const { steps, error } = JSON.parse(data) as RunData;
  return { ...run, steps, error };
}

function researchInFlight(task: Task | null): boolean {
  return task?.status === "queued" || task?.status === "running";
}

function applyResearchResult(proposal: AfterMergeProposal, task: Task | null) {
  try {
    if (!task || !["done", "needs_review", "approved"].includes(task.status)) {
      throw new Error("Research failed or was cancelled. Send feedback to research again");
    }
    if (task.report?.completion?.status !== "completed") {
      throw new Error("Research did not report completed planning. Review the research report and send feedback");
    }
    proposal.plan = validateAfterMergePlan(task.report.afterMergePlan);
    proposal.status = "needs_review";
    proposal.error = null;
  } catch (err) {
    proposal.status = "blocked";
    proposal.error = errorMessage(err);
  }
}

function logTail(logs: string, bytes: number): string {
  if (bytes <= 0) return "";
  const length = Buffer.byteLength(logs);
  if (length <= bytes) return logs;
  const buffer = Buffer.from(logs);
  let start = length - bytes;
  // Skip any UTF-8 continuation bytes at the cut so the suffix is valid text.
  while ((buffer[start]! & 0xc0) === 0x80) start++;
  return buffer.toString("utf8", start);
}

export class AfterMergeStore {
  constructor(private readonly store: Pick<Store, "db" | "getTask" | "addEvent">) {}

  private get db() { return this.store.db; }

  config(repoId: string): AfterMergeConfig {
    const raw = getSetting(this.store, `after_merge:${repoId}`);
    const config = raw ? JSON.parse(raw) as Omit<AfterMergeConfig, "repoId">
      : { enabled: false, steps: [], prompt: null, savedAt: null, savedBy: null };
    return { ...config, repoId };
  }

  setConfig(repoId: string, config: Omit<AfterMergeConfig, "repoId"> | AfterMergeConfig): void {
    const { enabled, steps, prompt, savedAt, savedBy } = config;
    setSetting(this.store, `after_merge:${repoId}`, JSON.stringify({ enabled, steps, prompt, savedAt, savedBy }));
  }

  editors(repoId: string): AfterMergeEditor[] {
    const rows = this.db.prepare(`SELECT operator_id AS operatorId, username, name, granted_at AS grantedAt, granted_by AS actor
      FROM after_merge_editors JOIN operators ON operators.id = operator_id
      WHERE repo_id = ? ORDER BY username`).all(repoId) as (Omit<AfterMergeEditor, "grantedBy"> & { actor: string })[];
    return rows.map(({ actor, ...editor }) => ({ ...editor, grantedBy: JSON.parse(actor) as EventActor | null }));
  }

  isEditor(repoId: string, operatorId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM after_merge_editors WHERE repo_id = ? AND operator_id = ?").get(repoId, operatorId);
  }

  grant(repoId: string, operatorId: string, by: EventActor | null, at: string): boolean {
    return this.db.prepare(`INSERT INTO after_merge_editors(repo_id, operator_id, granted_by, granted_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(repo_id, operator_id) DO NOTHING`).run(repoId, operatorId, JSON.stringify(by), at).changes > 0;
  }

  revoke(repoId: string, operatorId: string): boolean {
    return this.db.prepare("DELETE FROM after_merge_editors WHERE repo_id = ? AND operator_id = ?").run(repoId, operatorId).changes > 0;
  }

  recordChange(repoId: string, by: EventActor | null, action: AfterMergeChange["action"], detail: string, at: string): void {
    this.db.prepare("INSERT INTO after_merge_changes(repo_id, actor, action, detail, ts) VALUES (?, ?, ?, ?, ?)")
      .run(repoId, JSON.stringify(by), action, detail, at);
  }

  changes(repoId: string, limit: number): AfterMergeChange[] {
    const rows = this.db.prepare(`SELECT CAST(id AS TEXT) AS id, repo_id AS repoId, ts AS at, actor, action, detail
      FROM after_merge_changes WHERE repo_id = ? ORDER BY after_merge_changes.id DESC LIMIT ?`)
      .all(repoId, limit) as (Omit<AfterMergeChange, "by"> & { actor: string })[];
    return rows.map(({ actor, ...change }) => ({ ...change, by: JSON.parse(actor) as EventActor | null }));
  }

  create(input: NewAfterMergeProposal): AfterMergeProposal {
    const at = now();
    const proposal: AfterMergeProposal = { ...input, id: shortId("p"), revision: 1, status: "researching",
      plan: null, feedback: [], error: null, createdAt: at, updatedAt: at };
    this.db.prepare(`INSERT INTO after_merge_proposals(id, repo_id, status, research_task_id, data, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(proposal.id, proposal.repoId, proposal.status, proposal.researchTaskId,
      JSON.stringify(proposal), at, at);
    return proposal;
  }

  private readProposal(id: string): AfterMergeProposal | null {
    const row = this.db.prepare("SELECT data FROM after_merge_proposals WHERE id = ?").get(id) as JsonRow | undefined;
    return row ? JSON.parse(row.data) as AfterMergeProposal : null;
  }

  private writeProposal(proposal: AfterMergeProposal): AfterMergeProposal {
    proposal.revision++;
    proposal.updatedAt = now();
    this.db.prepare("UPDATE after_merge_proposals SET status = ?, research_task_id = ?, data = ?, updated_at = ? WHERE id = ?")
      .run(proposal.status, proposal.researchTaskId, JSON.stringify(proposal), proposal.updatedAt, proposal.id);
    return proposal;
  }

  get(id: string): AfterMergeProposal | null {
    const proposal = this.readProposal(id);
    if (proposal?.status !== "researching" || researchInFlight(this.store.getTask(proposal.researchTaskId))) return proposal;
    return this.db.transaction(() => {
      // Another reader or operator may have moved the proposal since the first read.
      const current = this.readProposal(id);
      if (current?.status !== "researching") return current;
      const task = this.store.getTask(current.researchTaskId);
      if (researchInFlight(task)) return current;
      applyResearchResult(current, task);
      return this.writeProposal(current);
    }).immediate();
  }

  latestForRepo(repoId: string): AfterMergeProposal | null {
    const row = this.db.prepare("SELECT id FROM after_merge_proposals WHERE repo_id = ? ORDER BY rowid DESC LIMIT 1")
      .get(repoId) as { id: string } | undefined;
    return row ? this.get(row.id) : null;
  }

  private updateProposal(id: string, revision: unknown, update: (proposal: AfterMergeProposal) => void): AfterMergeProposal {
    return this.db.transaction(() => {
      const proposal = this.get(id);
      if (!proposal) throw new Error(`No after-merge proposal ${id}`);
      if (!Number.isSafeInteger(revision) || proposal.revision !== revision) {
        throw new Error("The after-merge proposal changed. Reload it before deciding");
      }
      if (proposal.status === "saved" || proposal.status === "discarded") throw new Error("This after-merge proposal has ended");
      update(proposal);
      return this.writeProposal(proposal);
    }).immediate();
  }

  addFeedback(id: string, revision: unknown, entry: AfterMergeProposal["feedback"][number], newResearchTaskId: string): AfterMergeProposal {
    return this.updateProposal(id, revision, (proposal) => {
      if (proposal.status === "researching") throw new Error("Wait for research to finish before sending feedback");
      proposal.feedback.push(entry);
      proposal.researchTaskId = newResearchTaskId;
      proposal.status = "researching";
      proposal.plan = null;
      proposal.error = null;
    });
  }

  setPlan(id: string, revision: unknown, plan: AfterMergePlan): AfterMergeProposal {
    return this.updateProposal(id, revision, (proposal) => {
      if (proposal.status === "researching") throw new Error("Wait for research to finish before editing the plan");
      proposal.plan = validateAfterMergePlan(plan);
      proposal.status = "needs_review";
      proposal.error = null;
    });
  }

  markSaved(id: string, revision: unknown): AfterMergeProposal {
    return this.updateProposal(id, revision, (proposal) => {
      if (proposal.status !== "needs_review" || !proposal.plan) throw new Error("A valid plan is required before saving");
      proposal.status = "saved";
    });
  }

  markDiscarded(id: string, revision: unknown): AfterMergeProposal {
    return this.updateProposal(id, revision, (proposal) => { proposal.status = "discarded"; });
  }

  /** Capture the enabled plan inside the transaction that records the merge. */
  stage(repoId: string, taskId: string, commit: string): void {
    const { enabled, steps } = this.config(repoId);
    if (!enabled || !steps.length) return;
    this.db.prepare("INSERT INTO after_merge_pending(task_id, repo_id, commit_sha, planned_steps) VALUES (?, ?, ?, ?)")
      .run(taskId, repoId, commit, JSON.stringify(steps));
  }

  /** Called under the write lock before claiming work or adding a newer run. */
  private materializePending(): void {
    const pending = this.db.prepare(`SELECT task_id AS taskId, repo_id AS repoId, commit_sha AS "commit", planned_steps AS plannedSteps
      FROM after_merge_pending ORDER BY rowid`).all() as PendingRun[];
    for (const { repoId, taskId, commit, plannedSteps } of pending) {
      this.insertRun(repoId, taskId, commit, JSON.parse(plannedSteps) as AfterMergeStep[]);
      this.store.addEvent(taskId, "note", "After-merge steps queued");
      this.db.prepare("DELETE FROM after_merge_pending WHERE task_id = ?").run(taskId);
    }
  }

  reconcilePending(): void {
    this.db.transaction(() => this.materializePending()).immediate();
  }

  enqueue(repoId: string, taskId: string, commit: string, steps: AfterMergeStep[]): AfterMergeRun {
    return this.db.transaction(() => {
      this.materializePending();
      return this.insertRun(repoId, taskId, commit, steps);
    }).immediate();
  }

  private insertRun(repoId: string, taskId: string, commit: string, steps: AfterMergeStep[]): AfterMergeRun {
    const run: AfterMergeRun = { id: shortId("am"), repoId, taskId, commit, status: "queued",
      queuedAt: now(), startedAt: null, finishedAt: null, steps: [], error: null };
    this.db.prepare("UPDATE after_merge_runs SET status = 'superseded', finished_at = ? WHERE repo_id = ? AND status = 'queued'")
      .run(run.queuedAt, repoId);
    const data: RunData = { plannedSteps: steps, steps: [], error: null };
    this.db.prepare(`INSERT INTO after_merge_runs(id, repo_id, task_id, commit_sha, status, data, queued_at)
      VALUES (?, ?, ?, ?, 'queued', ?, ?)`).run(run.id, repoId, taskId, commit, JSON.stringify(data), run.queuedAt);
    return run;
  }

  claimNext(): ClaimedAfterMergeRun | null {
    return this.db.transaction(() => {
      this.materializePending();
      const row = this.db.prepare(`UPDATE after_merge_runs SET status = 'running', started_at = ? WHERE id = (
        SELECT queued.id FROM after_merge_runs AS queued WHERE queued.status = 'queued' AND NOT EXISTS (
          SELECT 1 FROM after_merge_runs AS active WHERE active.repo_id = queued.repo_id AND active.status = 'running'
        ) ORDER BY queued.rowid LIMIT 1
      ) RETURNING ${RUN_COLUMNS}`).get(now()) as RunRow | undefined;
      if (!row) return null;
      const { data, ...run } = row;
      return { ...run, ...JSON.parse(data) as RunData };
    }).immediate();
  }

  private runRow(runId: string): RunRow | undefined {
    return this.db.prepare(`SELECT ${RUN_COLUMNS} FROM after_merge_runs WHERE id = ?`).get(runId) as RunRow | undefined;
  }

  getRun(runId: string): AfterMergeRun | null {
    const row = this.runRow(runId);
    return row ? publicRun(row) : null;
  }

  /** The caller supplies redacted output. Retain the newest 256 KiB across all steps. */
  recordStep(runId: string, result: AfterMergeStepResult): boolean {
    return this.db.transaction(() => {
      const row = this.runRow(runId);
      if (row?.status !== "running") return false;
      const data = JSON.parse(row.data) as RunData;
      data.steps.push({ ...result });
      let remaining = RUN_LOG_BYTES;
      for (let i = data.steps.length - 1; i >= 0; i--) {
        const step = data.steps[i]!;
        step.logs = logTail(step.logs, remaining);
        remaining -= Buffer.byteLength(step.logs);
      }
      this.db.prepare("UPDATE after_merge_runs SET data = ? WHERE id = ?").run(JSON.stringify(data), runId);
      return true;
    }).immediate();
  }

  finish(runId: string, status: "passed" | "failed", error: string | null): boolean {
    return this.db.prepare(`UPDATE after_merge_runs SET status = ?, finished_at = ?, data = json_set(data, '$.error', ?)
      WHERE id = ? AND status = 'running'`).run(status, now(), error, runId).changes > 0;
  }

  /** A run this factory stopped part way through. */
  interrupt(runId: string, error: string | null): boolean {
    return this.db.prepare(`UPDATE after_merge_runs SET status = 'interrupted', finished_at = ?, data = json_set(data, '$.error', ?)
      WHERE id = ? AND status = 'running'`).run(now(), error, runId).changes > 0;
  }

  interruptRunning(): AfterMergeRun[] {
    const rows = this.db.prepare(`UPDATE after_merge_runs SET status = 'interrupted', finished_at = ?
      WHERE status = 'running' RETURNING ${RUN_COLUMNS}`).all(now()) as RunRow[];
    return rows.map(publicRun);
  }

  cancel(runId: string): boolean {
    return this.db.prepare(`UPDATE after_merge_runs SET status = 'cancelled', finished_at = ?
      WHERE id = ? AND status = 'queued'`).run(now(), runId).changes > 0;
  }

  requeue(runId: string): AfterMergeRun | null {
    const row = this.runRow(runId);
    if (!row) return null;
    const { plannedSteps } = JSON.parse(row.data) as RunData;
    return this.enqueue(row.repoId, row.taskId, row.commit, plannedSteps);
  }

  listForTask(taskId: string): AfterMergeRun[] {
    const rows = this.db.prepare(`SELECT ${RUN_COLUMNS} FROM after_merge_runs WHERE task_id = ? ORDER BY rowid DESC`).all(taskId) as RunRow[];
    return rows.map(publicRun);
  }

  listForRepo(repoId: string, limit: number): AfterMergeRun[] {
    const rows = this.db.prepare(`SELECT ${RUN_COLUMNS} FROM after_merge_runs WHERE repo_id = ? ORDER BY rowid DESC LIMIT ?`)
      .all(repoId, limit) as RunRow[];
    return rows.map(publicRun);
  }

  lastRun(repoId: string): LastRun | null {
    return (this.db.prepare(`SELECT id, status, task_id AS taskId, finished_at AS finishedAt
      FROM after_merge_runs WHERE repo_id = ? ORDER BY rowid DESC LIMIT 1`).get(repoId) as LastRun | undefined) ?? null;
  }

  pruneRunLogs(cutoff: string): void {
    this.db.prepare(`UPDATE after_merge_runs SET data = json_set(data, '$.steps', (
      SELECT json_group_array(json_set(step.value, '$.logs', '')) FROM json_each(after_merge_runs.data, '$.steps') AS step
    )) WHERE id IN (
      SELECT id FROM after_merge_runs WHERE finished_at < ? AND EXISTS (
        SELECT 1 FROM json_each(after_merge_runs.data, '$.steps') AS step WHERE json_extract(step.value, '$.logs') != ''
      ) ORDER BY rowid LIMIT 100
    )`).run(cutoff);
  }
}
