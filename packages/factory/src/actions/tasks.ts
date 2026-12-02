import {
  AUTONOMY_LABEL,
  KIND_LABEL,
  STATUS_LABEL,
  driverLabel,
  settingsLabel,
  type CrewSchedule,
  type NewTask,
  type Task,
  type TaskGates,
  type TaskRunOptions,
  type TaskStatus,
} from "@crane/contracts";
import type { Store } from "@crane/storage";
import type { NewTaskRecord, StatusTransition } from "@crane/storage";
import {
  MAX_GATES,
  checkAcceptance,
  checkAcceptanceChecks,
  checkLookouts,
  checkScheduledAt,
  checkTaskAgent,
  checkTaskRunOptions,
  nextRun,
  type TaskAgentInput,
  type TaskRun,
} from "../action-inputs.js";
import { checkInheritedRunner, requireExistingRunnerOwner, resolveTaskRunner } from "./runners.js";
import { noteRetryRouting, retryRun, selectedRetryRoute } from "../retry-routing.js";

export function needTask(store: Store, id: string): Task {
  const m = store.getTask(id);
  if (!m) throw new Error(`No task ${id}`);
  return m;
}

/** An operator decision that applies only while the task is still in one of `from`. */
export type Decision = StatusTransition & {
  /** The operator event, written only by the caller that wins. */
  event: string;
  /** Data recorded on the operator event. */
  eventData?: Record<string, unknown>;
  /** What the task was doing that allowed the decision, for the loser's error, such as "waiting for review". */
  waiting: string;
};

/**
 * Claim a decision synchronously, before any await. The operator event, the
 * status change and `also` commit together only while the task is still in
 * `from`; otherwise nothing is written and this throws, naming the task's
 * current status. Of operators racing, in one process or several sharing the
 * database, exactly one wins, and side effects belong after the claim.
 */
export function claimDecision(store: Store, id: string, decision: Decision, also?: () => void) {
  store.transaction(() => {
    store.addEvent(id, "operator", decision.event, decision.eventData);
    if (!store.transitionStatus(id, decision)) {
      throw new Error(`Task ${id} isn't ${decision.waiting} any more. It's ${statusPhrase(needTask(store, id).status)}`);
    }
    also?.();
  }, { immediate: true });
}

/** Refuse a decision up front when the task isn't in one of `from`, naming the status it's in. */
export function requireStatus(task: Task, from: TaskStatus[], waiting: string) {
  if (!from.includes(task.status)) throw new Error(`Task ${task.id} isn't ${waiting}. It's ${statusPhrase(task.status)}`);
}

function statusPhrase(status: TaskStatus): string {
  return status === "needs_review" ? "waiting for review" : STATUS_LABEL[status].toLowerCase();
}

function runLabel(run: TaskRun): string {
  const settings = settingsLabel({ model: run.model, effort: run.effort });
  return `${run.driver ? driverLabel(run.driver) : "the default agent"}${settings ? ` (${settings})` : ""}`;
}

/**
 * Prerequisites, acceptance criteria and acceptance checks for a new task,
 * checked. Each prerequisite must be an existing task in the same repo, since
 * only its landing there puts its changes in this task's checkout.
 */
function checkGates(store: Store, input: TaskGates, repoId: string | null): Required<TaskGates> {
  const acceptance = checkAcceptance(input.acceptance);
  const acceptanceChecks = checkAcceptanceChecks(input.acceptanceChecks, repoId ? store.repoChecks(repoId) : []);
  const given: unknown = input.prerequisites ?? [];
  if (!Array.isArray(given) || given.some((id) => typeof id !== "string")) throw new Error("Prerequisites must be a list of task ids");
  const prerequisites: string[] = [];
  for (const raw of given as string[]) {
    const id = raw.trim();
    if (!id) continue;
    const t = store.getTask(id);
    if (!t) throw new Error(`No task ${id} to wait for`);
    if (t.repoId !== repoId) throw new Error(`Task ${t.id} is in another repo, so its changes would never reach this one`);
    if (!prerequisites.includes(t.id)) prerequisites.push(t.id);
  }
  if (prerequisites.length > MAX_GATES) throw new Error(`Give at most ${MAX_GATES} prerequisites`);
  return { prerequisites, acceptance, acceptanceChecks };
}

/**
 * Check a new task in the order API clients and tests see errors, and return
 * what to store: factory work with no repo goes to Crane's own, if connected.
 */
function checkNewTask(store: Store, input: NewTask): NewTaskRecord {
  // From the API and CLI flags as given. Only an exact "observe" is read-only, so "Observe" would get a writing agent.
  if (!Object.hasOwn(AUTONOMY_LABEL, input.autonomy)) throw new Error(`Unknown autonomy “${input.autonomy}”. Use one of: ${Object.keys(AUTONOMY_LABEL).join(", ")}`);
  if (!Object.hasOwn(KIND_LABEL, input.kind)) throw new Error(`Unknown kind “${input.kind}”. Use one of: ${Object.keys(KIND_LABEL).join(", ")}`);
  if (typeof input.brief !== "string") throw new Error("A task's brief must be text");
  if (input.preApprove !== undefined && typeof input.preApprove !== "boolean") throw new Error("Pre-approval must be a boolean");
  if (input.preApprove && input.autonomy === "observe") throw new Error("This task is investigate-only, so it has nothing to merge");
  if (input.acceptanceChecks?.length && input.autonomy === "observe") throw new Error("This task is investigate-only, so Crane runs no checks on it");
  if (input.kind !== "factory_feature" && !input.repoId) throw new Error("Choose a repo for this task");
  const repoId = input.repoId || (store.listRepos().find((r) => r.isFactory)?.id ?? null);
  if (typeof input.title !== "string" || !input.title.trim()) throw new Error("Give the task a title");
  // Nobody else claims an assigned task, so it must name someone on the crew.
  if (input.assignee && !store.listAgents().some((a) => a.id === input.assignee)) {
    throw new Error(`No crew member ${input.assignee}`);
  }
  return {
    ...input,
    repoId,
    ...checkTaskRunOptions(input),
    ...checkGates(store, input, repoId),
    lookouts: checkLookouts(input.lookouts),
    scheduledAt: checkScheduledAt(input.scheduledAt),
    assignee: input.assignee || null,
    driverSettings: null,
  };
}

export function createTask(store: Store, input: NewTask, schedule?: CrewSchedule): Task {
  return store.transaction(() => {
    const checked = checkNewTask(store, input);
    const runnerId = schedule ? schedule.runnerId : resolveTaskRunner(store, input.runnerId);
    if (schedule && runnerId) {
      const runner = store.runners.byId(runnerId);
      if (!runner || runner.revokedAt) throw new Error("The schedule's container was removed. Choose another container");
    }
    const task = store.createTask({ ...checked, runnerId, scheduleId: schedule?.id });
    // Remembered so the next instruction that doesn't name a repo defaults to this one.
    if (task.repoId) store.setSetting("last_repo", task.repoId);
    return task;
  }, { immediate: true });
}

/** Reorder waiting work; scheduling, crew assignment and prerequisites still apply. */
export function moveQueuedTask(store: Store, id: string, beforeId: unknown): Task[] {
  if (beforeId !== null && (typeof beforeId !== "string" || !beforeId.trim())) {
    throw new Error("Give beforeId as a task id, or null to move to the end of the queue");
  }
  return store.moveQueuedTask(needTask(store, id).id, beforeId === null ? null : needTask(store, beforeId).id);
}

/** Reschedule queued work, or clear its time without waiving prerequisites. */
export function schedule(store: Store, id: string, scheduledAt: unknown): Task {
  const task = needTask(store, id);
  const time = checkScheduledAt(scheduledAt);
  if (!store.setTaskSchedule(task.id, time)) throw new Error(`Task ${task.id} isn't queued, so its start time can't change`);
  return needTask(store, task.id);
}

/**
 * Change the agent, model or effort of a task that hasn't started. It applies
 * when a crew member picks the task up. A task that already ran starts a new
 * session on the work so far if the agent changes.
 */
export function changeAgent(store: Store, id: string, input: TaskAgentInput): Task {
  return store.transaction(() => {
    const task = needTask(store, id);
    const { run, changeRun, runnerId } = checkTaskAgent(task, input);
    if (changeRun && task.status !== "queued") throw new Error(`Task ${task.id} isn't queued, so its agent can't change`);
    if (runnerId !== undefined) changeTaskRunner(store, task, runnerId);
    if (changeRun && (run.driver !== task.driver || run.model !== task.model || run.effort !== task.effort)) {
      store.setTaskAgent(task.id, run, `Changed agent to ${runLabel(run)}`);
    }
    return needTask(store, task.id);
  }, { immediate: true });
}

/** The claim and the owner check share the caller's write lock. Sessions belong to the old route. */
function changeTaskRunner(store: Store, task: Task, runnerId: string | null): void {
  if (task.status === "running" || task.status === "merging") {
    throw new Error("Wait for the task to stop running or merging before changing its container");
  }
  requireExistingRunnerOwner(store, task.runnerId);
  resolveTaskRunner(store, runnerId);
  if (task.runnerId === runnerId) return;
  store.updateTask(task.id, { runnerId, sessionId: null });
  const name = runnerId ? store.runners.byId(runnerId)!.name : null;
  store.addEvent(task.id, "operator", name ? `Changed container to ${name}` : "Cleared container", { runnerId });
}

/**
 * Let a queued task start without waiting for its prerequisites to land. This
 * is the operator approving a reduced scope: the agent is told their changes
 * may be missing, and works from what's on the default branch.
 */
export function waivePrerequisites(store: Store, id: string, note?: string): Task {
  const m = needTask(store, id);
  if (note !== undefined && typeof note !== "string") throw new Error("Note must be text");
  const waiting = store.unmetPrerequisites(m);
  if (!waiting.length) {
    throw new Error(m.prerequisitesWaivedAt ? `Task ${m.id}'s prerequisites are already waived` : `Task ${m.id} isn't waiting for any prerequisites`);
  }
  if (!store.waivePrerequisites(m.id)) throw new Error(`Task ${m.id} isn't queued, so there's nothing to start early`);
  const ids = waiting.map((t) => t.id).join(", ");
  store.addEvent(m.id, "operator", note ? `Waived prerequisites ${ids}: ${note}` : `Waived prerequisites ${ids}`, {
    waived: waiting.map((t) => t.id),
    ...(note ? { note } : {}),
  });
  return needTask(store, id);
}

export function cancel(store: Store, id: string): Task {
  const m = needTask(store, id);
  const from: TaskStatus[] = ["queued", "running"];
  requireStatus(m, from, "in progress");
  // Its container job is cancelled with it, so the next heartbeat tells the container to stop even if no factory is running it.
  claimDecision(store, m.id, { event: "Cancelled by operator", from, to: "cancelled", message: "Cancelled", waiting: "in progress" },
    () => store.runners.cancelJobsFor(m.id));
  return needTask(store, id);
}

/**
 * Run a task again as a new one. Keep its chosen or last used agent unless
 * `driver` overrides it (null or "default" leaves selection to the factory).
 */
export function retry(store: Store, id: string, opts: { driver?: string | null } = {}): Task {
  // One transaction, so a goal can't adopt the task between the check and the retry.
  return store.transaction(() => {
    const goalId = store.goalForTask(needTask(store, id).id);
    if (goalId) throw new Error(`This task belongs to goal ${goalId}. Send feedback or retry the task from that goal to preserve its dependencies`);
    return retryTask(store, id, opts);
  }, { immediate: true });
}

/**
 * `retry` without the goal check, for the goal actions that keep a retried
 * task in its goal. The new task and the "Retried as" event commit together.
 */
export function retryTask(store: Store, id: string, opts: TaskRunOptions = {}): Task {
  return store.transaction(() => queueRetry(store, needTask(store, id), opts), { immediate: true });
}

function queueRetry(store: Store, m: Task, opts: TaskRunOptions): Task {
  checkInheritedRunner(store, m.runnerId);
  const run = retryRun(store, m, opts);
  const tuned = opts.model !== undefined || opts.effort !== undefined;
  // A maintenance run goes back to the member it was started for.
  const next = store.createTask({ kind: m.kind, title: m.title, brief: m.brief, repoId: m.repoId, autonomy: m.autonomy,
    ...run, assignee: m.assignee, runnerId: m.runnerId,
    // Captured settings would fill in for a model or effort the operator just cleared.
    driverSettings: run.driver === m.driver && !tuned ? m.driverSettings : null, postmortemOf: m.postmortemOf,
    retryOf: m.id,
    // The same gates, but not a waiver: that approved the scope of the earlier run only.
    prerequisites: m.prerequisites, acceptance: m.acceptance, acceptanceChecks: m.acceptanceChecks, lookouts: m.lookouts });
  const on = run.driver || opts.driver !== undefined || tuned ? ` on ${runLabel(run)}` : "";
  store.addEvent(m.id, "operator", `Retried as ${next.id}${on}`, { taskId: next.id });
  noteRetryRouting(store, next, selectedRetryRoute(store, next));
  return next;
}

/**
 * Turn one finding from a report into its own task that is allowed to make
 * the change, optionally waiting on prerequisites, held to acceptance
 * criteria, and looking out for more along the way.
 */
export function followUp(store: Store, id: string, findingIndex: number, opts: TaskRunOptions & TaskGates & Pick<NewTask, "lookouts"> = {}): Task {
  return store.transaction(() => queueFollowUp(store, id, findingIndex, opts), { immediate: true });
}

function queueFollowUp(store: Store, id: string, findingIndex: number, opts: TaskRunOptions & TaskGates & Pick<NewTask, "lookouts">): Task {
  const m = needTask(store, id);
  if (!Number.isInteger(findingIndex) || findingIndex < 0) throw new Error("Choose a finding by its number");
  const f = m.report?.findings[findingIndex];
  if (!f) throw new Error(`Task ${m.id} has no finding #${findingIndex + 1}`);
  checkInheritedRunner(store, m.runnerId);
  const settings = nextRun(m, opts);
  const gates = checkGates(store, opts, m.repoId);
  const lookouts = checkLookouts(opts.lookouts);
  const next = store.createTask({
    kind: m.kind,
    title: f.title,
    brief: `${f.detail}\n\nFollow-up to task ${m.id}: “${m.title}”.`,
    repoId: m.repoId,
    runnerId: m.runnerId,
    autonomy: "propose",
    ...settings,
    ...gates,
    lookouts,
    followUp: { of: m.id, finding: findingIndex },
  });
  store.addEvent(m.id, "operator", `Started follow-up ${next.id}: ${f.title}`, { taskId: next.id, finding: findingIndex });
  return next;
}
