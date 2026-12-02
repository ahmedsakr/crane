import {
  validateAfterMergeSteps,
  type AfterMergeChange,
  type AfterMergeConfig,
  type AfterMergeEditor,
  type AfterMergeProposal,
  type AfterMergeRun,
  type AfterMergeStep,
  type AfterMergeView,
  type EventActor,
  type Repo,
  type TaskRunOptions,
} from "@crane/contracts";
import type { Store } from "@crane/storage";
import { checkAfterMergeText, checkBoolean, checkTaskRunOptions } from "../action-inputs.js";
import { afterMergeResearchTask } from "../after-merge-research.js";
import { AccessError } from "./access-errors.js";
import { SIGN_IN_FIRST, iso, type AccessDeps } from "./access-rules.js";
import {
  ONLY_ADMINS_CHOOSE_EDITORS,
  afterMergeView,
  canChangeAfterMerge,
  grantEditor,
  requireAfterMergeEditor,
  revokeEditor,
  snapshot,
} from "./after-merge-access.js";
import { needRepo } from "./repos.js";
import { resolveTaskRunner } from "./runners.js";

export const STALE_PROPOSAL = "The after-merge proposal changed. Reload it before deciding";
export const NOT_IN_REVIEW = "Only a proposal that needs review can be approved";
export const NOTHING_TO_ENABLE = "Save after-merge steps before turning them on";
const RECENT_HISTORY = 20;

export interface ApproveOptions {
  /** Turn the saved steps on. Defaults to true. */
  enable?: unknown;
  /** Steps the editor changed while approving; the proposal's plan otherwise. */
  steps?: unknown;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Discovery and feedback need someone to name; every operator and the host qualifies. */
function needActor(by: EventActor | null): EventActor {
  if (!by) throw new AccessError(401, SIGN_IN_FIRST);
  return snapshot(by);
}

function sameActor(a: EventActor | null, b: EventActor | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  return a.kind === "operator" && b.kind === "operator" ? a.id === b.id : a.name === b.name;
}

/** Whether `by` started this proposal or may change the repo's steps. */
function requireCreatorOrEditor(store: Store, by: EventActor | null, proposal: AfterMergeProposal): void {
  if (sameActor(by, proposal.createdBy)) return;
  if (!canChangeAfterMerge(store, by, proposal.repoId)) {
    throw new AccessError(403, "Only whoever started this proposal, admins, and this repo's after-merge editors can do that");
  }
}

/**
 * Everything an operator can do to a repo's after-merge steps. Any operator may
 * start a discovery and follow up on their own proposals; changing what runs
 * needs an after-merge editor. Each change checks permission inside the same
 * immediate transaction as its write, and records who made it.
 */
export class AfterMergeActions {
  constructor(private readonly deps: AccessDeps) {}

  private get store() { return this.deps.store; }

  /** Run `fn` atomically, so a refused or failed change leaves nothing behind. */
  private atomically<T>(fn: () => T): T {
    return this.store.transaction(fn, { immediate: true });
  }

  private log(repoId: string, by: EventActor | null, action: AfterMergeChange["action"], detail: string): void {
    this.store.afterMerge.recordChange(repoId, by && snapshot(by), action, detail, iso(this.deps.now()));
  }

  private proposal(id: string): AfterMergeProposal {
    const proposal = typeof id === "string" ? this.store.afterMerge.get(id) : null;
    if (!proposal) throw new AccessError(404, `No after-merge proposal ${String(id)}`);
    return proposal;
  }

  private run(id: string): AfterMergeRun {
    const run = typeof id === "string" ? this.store.afterMerge.getRun(id) : null;
    if (!run) throw new AccessError(404, `No after-merge run ${String(id)}`);
    return run;
  }

  private editorRepo(by: EventActor | null, repoId: string): Repo {
    const repo = needRepo(this.store, repoId);
    requireAfterMergeEditor(this.store, by, repo.id);
    return repo;
  }

  private researchTask(by: EventActor, repo: Repo, request: Parameters<typeof afterMergeResearchTask>[2]) {
    return this.store.createTask({ ...afterMergeResearchTask(this.store, repo, request), runnerId: resolveTaskRunner(this.store, undefined, by) });
  }

  private saveConfig(by: EventActor | null, repoId: string, config: Pick<AfterMergeConfig, "enabled" | "steps" | "prompt">): void {
    this.store.afterMerge.setConfig(repoId, { ...config, savedAt: iso(this.deps.now()), savedBy: by && snapshot(by) });
  }

  /** No gate: anyone who can see the repo can see its steps and who may change them. */
  view(by: EventActor | null, repoId: string): AfterMergeView {
    return afterMergeView(this.store, by, repoId);
  }

  /** Reading a proposal reconciles completed research before returning it. */
  getProposal(id: string): AfterMergeProposal {
    return this.proposal(id);
  }

  listRepoRuns(repoId: string): AfterMergeRun[] {
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new AccessError(404, "No such repo");
    return this.store.afterMerge.listForRepo(repo.id, RECENT_HISTORY);
  }

  listChanges(repoId: string): AfterMergeChange[] {
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new AccessError(404, "No such repo");
    return this.store.afterMerge.changes(repo.id, RECENT_HISTORY);
  }

  listTaskRuns(taskId: string): AfterMergeRun[] {
    const task = this.store.getTask(taskId);
    if (!task) throw new AccessError(404, "No such task");
    return this.store.afterMerge.listForTask(task.id);
  }

  /** Any operator: start read-only research that proposes commands for `prompt`. */
  discover(by: EventActor | null, repoId: string, prompt: unknown, research: TaskRunOptions = {}): AfterMergeProposal {
    const actor = needActor(by);
    const repo = needRepo(this.store, repoId);
    const text = checkAfterMergeText(prompt, "Describe what should happen after each merge");
    const options = checkTaskRunOptions(research);
    return this.atomically(() => {
      const task = this.researchTask(actor, repo, { prompt: text, research: options });
      const proposal = this.store.afterMerge.create({ repoId: repo.id, prompt: text, researchTaskId: task.id, createdBy: actor });
      this.store.addEvent(task.id, "operator", "Started after-merge discovery", { proposalId: proposal.id, actor });
      return proposal;
    });
  }

  /** The proposal's creator or an editor: research again with the previous plan and all feedback. */
  sendFeedback(by: EventActor | null, proposalId: string, revision: unknown, feedback: unknown): AfterMergeProposal {
    const actor = needActor(by);
    return this.atomically(() => {
      const proposal = this.proposal(proposalId);
      requireCreatorOrEditor(this.store, by, proposal);
      const text = checkAfterMergeText(feedback, "Give feedback");
      if (proposal.revision !== revision) throw new Error(STALE_PROPOSAL);
      const repo = needRepo(this.store, proposal.repoId);
      const previous = this.store.getTask(proposal.researchTaskId);
      const research = { driver: previous?.driver ?? null, model: previous?.model ?? null, effort: previous?.effort ?? null };
      const task = this.researchTask(actor, repo, { prompt: proposal.prompt, research, previous: proposal, feedback: text });
      const next = this.store.afterMerge.addFeedback(proposal.id, revision, { text, at: iso(this.deps.now()), by: actor }, task.id);
      this.store.addEvent(task.id, "operator", "Sent after-merge feedback", { proposalId: proposal.id, revision: next.revision, actor });
      return next;
    });
  }

  /** Editors only: replace the proposed steps before approving. */
  editPlan(by: EventActor | null, proposalId: string, revision: unknown, input: unknown): AfterMergeProposal {
    return this.atomically(() => {
      const proposal = this.proposal(proposalId);
      requireAfterMergeEditor(this.store, by, proposal.repoId);
      const steps = validateAfterMergeSteps(input);
      const plan = proposal.plan ?? { summary: "Steps entered by an editor", requirements: [], risks: [] };
      const next = this.store.afterMerge.setPlan(proposal.id, revision, { ...plan, steps });
      this.log(proposal.repoId, by, "edited", `Edited proposal ${proposal.id} to ${plural(steps.length, "step")}`);
      this.store.addEvent(proposal.researchTaskId, "operator", "Edited after-merge plan",
        { proposalId: proposal.id, revision: next.revision, actor: by && snapshot(by) });
      return next;
    });
  }

  /** Editors only: save a reviewed proposal's steps as the repo's after-merge steps. */
  approve(by: EventActor | null, proposalId: string, revision: unknown, options: ApproveOptions = {}): AfterMergeView {
    return this.atomically(() => {
      const proposal = this.proposal(proposalId);
      requireAfterMergeEditor(this.store, by, proposal.repoId);
      const enabled = checkBoolean(options.enable ?? true, "Turning the steps on");
      if (proposal.revision !== revision) throw new Error(STALE_PROPOSAL);
      if (proposal.status !== "needs_review" || !proposal.plan) throw new Error(NOT_IN_REVIEW);
      const steps = options.steps === undefined ? proposal.plan.steps : validateAfterMergeSteps(options.steps);
      this.store.afterMerge.markSaved(proposal.id, revision);
      this.saveConfig(by, proposal.repoId, { enabled, steps, prompt: proposal.prompt });
      const state = enabled ? "on" : "off";
      this.log(proposal.repoId, by, "saved", `Saved ${plural(steps.length, "step")} from proposal ${proposal.id}, turned ${state}`);
      this.store.addEvent(proposal.researchTaskId, "operator", "Approved after-merge steps",
        { proposalId: proposal.id, revision, enabled, actor: by && snapshot(by) });
      return afterMergeView(this.store, by, proposal.repoId);
    });
  }

  /** The proposal's creator or an editor. Saved steps stay as they are. */
  discard(by: EventActor | null, proposalId: string): AfterMergeProposal {
    return this.atomically(() => {
      const proposal = this.proposal(proposalId);
      requireCreatorOrEditor(this.store, by, proposal);
      const next = this.store.afterMerge.markDiscarded(proposal.id, proposal.revision);
      this.log(proposal.repoId, by, "discarded", `Discarded proposal ${proposal.id}`);
      this.store.addEvent(proposal.researchTaskId, "operator", "Discarded after-merge proposal",
        { proposalId: proposal.id, actor: by && snapshot(by) });
      return next;
    });
  }

  /** Editors only: save steps by hand, like configureChecks. Whether they run stays as it was. */
  setSteps(by: EventActor | null, repoId: string, input: unknown): AfterMergeView {
    return this.atomically(() => {
      const repo = this.editorRepo(by, repoId);
      const steps: AfterMergeStep[] = validateAfterMergeSteps(input);
      const { enabled, prompt } = this.store.afterMerge.config(repo.id);
      this.saveConfig(by, repo.id, { enabled, steps, prompt });
      this.log(repo.id, by, "saved", `Saved ${plural(steps.length, "step")} by hand`);
      return afterMergeView(this.store, by, repo.id);
    });
  }

  /** Editors only: remove the saved steps and turn them off. Clearing nothing logs nothing. */
  clear(by: EventActor | null, repoId: string): AfterMergeView {
    return this.atomically(() => {
      const repo = this.editorRepo(by, repoId);
      const config = this.store.afterMerge.config(repo.id);
      if (config.steps.length || config.enabled || config.prompt) {
        this.saveConfig(by, repo.id, { enabled: false, steps: [], prompt: null });
        this.log(repo.id, by, "cleared", `Cleared ${plural(config.steps.length, "step")}`);
      }
      return afterMergeView(this.store, by, repo.id);
    });
  }

  /** Editors only: turn the saved steps on or off. Turning on needs steps; no change logs nothing. */
  setEnabled(by: EventActor | null, repoId: string, input: unknown): AfterMergeView {
    return this.atomically(() => {
      const repo = this.editorRepo(by, repoId);
      const enabled = checkBoolean(input, "Turning the steps on");
      const config = this.store.afterMerge.config(repo.id);
      if (enabled && !config.steps.length) throw new Error(NOTHING_TO_ENABLE);
      if (config.enabled !== enabled) {
        this.store.afterMerge.setConfig(repo.id, { ...config, enabled });
        this.log(repo.id, by, enabled ? "enabled" : "disabled", `Turned ${plural(config.steps.length, "step")} ${enabled ? "on" : "off"}`);
      }
      return afterMergeView(this.store, by, repo.id);
    });
  }

  /** Editors only: queue a finished run's steps again for the same commit. */
  rerun(by: EventActor | null, runId: string): AfterMergeRun {
    return this.atomically(() => {
      const run = this.run(runId);
      requireAfterMergeEditor(this.store, by, run.repoId);
      if (run.status === "queued" || run.status === "running") throw new Error(`After-merge run ${run.id} is already ${run.status}`);
      const next = this.store.afterMerge.requeue(run.id)!;
      this.log(run.repoId, by, "rerun", `Reran ${run.id} for ${run.commit.slice(0, 12)} as ${next.id}`);
      return next;
    });
  }

  /** Editors only: cancel a run that hasn't started. */
  cancel(by: EventActor | null, runId: string): AfterMergeRun {
    return this.atomically(() => {
      const run = this.run(runId);
      requireAfterMergeEditor(this.store, by, run.repoId);
      if (!this.store.afterMerge.cancel(run.id)) throw new Error(`Only a queued after-merge run can be cancelled; ${run.id} is ${run.status}`);
      this.log(run.repoId, by, "cancelled", `Cancelled ${run.id} for ${run.commit.slice(0, 12)}`);
      return this.run(run.id);
    });
  }

  /** Admins only. */
  grantEditor(by: EventActor | null, repoId: string, username: unknown): AfterMergeEditor[] {
    if (!by) throw new AccessError(403, ONLY_ADMINS_CHOOSE_EDITORS);
    return grantEditor(this.deps, by, repoId, username);
  }

  /** Admins only. */
  revokeEditor(by: EventActor | null, repoId: string, username: unknown): AfterMergeEditor[] {
    if (!by) throw new AccessError(403, ONLY_ADMINS_CHOOSE_EDITORS);
    return revokeEditor(this.deps, by, repoId, username);
  }
}
