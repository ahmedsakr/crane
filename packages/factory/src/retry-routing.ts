import { driverLabel, EFFORT_LEVELS, isDriverName, type Task, type TaskRunOptions } from "@crane/contracts";
import type { Store } from "@crane/storage";
import { nextRun, type TaskRun } from "./action-inputs.js";
import { taskDriverSettings } from "./drivers.js";

/** A fresh task has no runs of its own, so carry over the last route's known choices. */
export function retryRun(store: Store, task: Task, input: TaskRunOptions): TaskRun {
  const previous = store.listRuns(task.id).reverse().find(run => run.kind === "work");
  const sameRunner = previous?.runnerId === task.runnerId;
  const driver = task.driver ?? (sameRunner && isDriverName(previous?.driver) ? previous.driver : null);
  const run = nextRun({ driver, model: task.model, effort: task.effort }, input);
  if (!isDriverName(run.driver) || run.driver !== driver || input.effort !== undefined || run.effort) return run;
  const settings = taskDriverSettings(store, task, run.driver);
  const used = sameRunner && previous?.driver === run.driver ? previous.effort : null;
  const effort = task.driverSettings?.effort ?? used ?? settings.effort;
  return { ...run, effort: effort && EFFORT_LEVELS[run.driver].includes(effort) ? effort : null };
}

type RetryRoute = Pick<Task, "driver" | "effort" | "runnerId">;

export function selectedRetryRoute(store: Store, task: Task): RetryRoute {
  const { driver, runnerId } = task;
  const effort = driver ? taskDriverSettings(store, task, driver).effort : null;
  return { driver, runnerId, effort };
}

function routeLabel(store: Store, route: RetryRoute): string {
  const name = route.driver ? driverLabel(route.driver) : "the agent selected at pickup";
  const effort = route.effort ? ` at ${route.effort} effort` : "";
  const runner = route.runnerId ? `container '${store.runners.byId(route.runnerId)?.name ?? route.runnerId}'` : "the factory's crew";
  return `${name}${effort} on ${runner}`;
}

function captureExpected(store: Store, retry: Task): boolean {
  if (retry.autonomy === "observe") return false;
  // Fresh retries can fail before they report. Keep the earlier visual evidence through those attempts.
  let source = retry.retryOf ? store.getTask(retry.retryOf) : null;
  while (source) {
    if (source.report?.visualReview?.required) return true;
    source = source.retryOf ? store.getTask(source.retryOf) : null;
  }
  // A named capture command is also evidence on a first retry with no earlier report.
  return [retry.brief, ...retry.acceptance].some(text => /\bnpm\s+run\s+screenshot(?=\s|`|$)/i.test(text));
}

function captureCapability(driver: string | null): string {
  if (driver === "codex") return "Codex's sandbox blocks local listeners, so it cannot run Crane's browser capture";
  if (driver === "simulated") return "The simulated agent cannot capture the UI";
  return "Local listener and Chromium support is unverified for this route";
}

export function noteRetryRouting(store: Store, task: Task, route: RetryRoute, dispatch = false): void {
  const label = routeLabel(store, route);
  if (dispatch && task.preApprovedAt) noteApprovalMismatch(store, task, route);
  const runner = route.runnerId ? store.runners.summary(route.runnerId, Date.now()) : null;
  if (!dispatch && runner?.online && isDriverName(route.driver) && !runner.drivers.includes(route.driver)) {
    store.addEvent(task.id, "note", `Retry selected ${label}. That container does not advertise ${driverLabel(route.driver)}. Sign in there or change the queued route before pickup`);
  }
  if (!captureExpected(store, task)) return;
  const decision = task.preApprovedAt
    ? "Pre-approval allows Crane to waive candidate visual review. Arrange operator capture separately or undo pre-approval if inspection should happen before merge."
    : "If agent capture is unavailable, capture and inspect the candidate during operator review.";
  const stage = dispatch ? "Retry dispatch" : "Retry queued";
  store.addEvent(task.id, "note", `${stage} on ${label}. ${captureCapability(route.driver)}. ${decision}`);
}

function noteApprovalMismatch(store: Store, task: Task, route: RetryRoute): void {
  const approval = store.listEvents(task.id).reverse().find(event => event.type === "operator" && event.data?.preApproved === true);
  const approved = approval?.data?.retryRoute as RetryRoute | undefined;
  if (!approved || (approved.runnerId === route.runnerId && (!approved.driver || approved.driver === route.driver)
    && (!approved.driver || approved.effort === route.effort))) return;
  store.addEvent(task.id, "note", `Retry route changed after pre-approval from ${routeLabel(store, approved)} to ${routeLabel(store, route)}. Recheck the validation path before relying on this run`);
}
