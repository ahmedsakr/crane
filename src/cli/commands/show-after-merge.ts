import { AFTER_MERGE_RUN_STATUS_LABEL, AFTER_MERGE_STEP_STATUS_LABEL, type AfterMergeRun, type Task } from "@crane/contracts";
import type { Store } from "@crane/storage";
import * as ui from "../ui.js";

function mergedTaskRuns(store: Store, task: Task): AfterMergeRun[] {
  return task.status === "merged" ? store.afterMerge.listForTask(task.id) : [];
}

export function afterMergeRunSummary(run: AfterMergeRun): string {
  return `  ${run.id} · ${AFTER_MERGE_RUN_STATUS_LABEL[run.status]} · ${run.taskId} · ${run.commit.slice(0, 12)}`;
}

export function taskAfterMergeRuns(store: Store, task: Task, showLogs: boolean) {
  const runs = mergedTaskRuns(store, task);
  if (!runs.length) return {};
  return {
    afterMergeRuns: showLogs ? runs : runs.map((run) => ({
      ...run,
      steps: run.steps.map(({ logs, ...step }) => step),
    })),
  };
}

export function afterMergeRunLines(store: Store, task: Task, showLogs: boolean): string[] {
  const runs = mergedTaskRuns(store, task);
  if (!runs.length) return [];
  const lines = [ui.section("After-merge runs", runs.length)];
  for (const run of runs) {
    lines.push(afterMergeRunSummary(run));
    if (run.error) lines.push(ui.wrap(run.error, 4));
    for (const step of run.steps) {
      const exit = step.exitCode === null ? "" : ` · exit ${step.exitCode}`;
      lines.push(`    ${AFTER_MERGE_STEP_STATUS_LABEL[step.status]} · ${step.command}${exit}`);
      const logs = showLogs && ui.formatCheckLog(step.logs);
      if (logs) lines.push(logs);
    }
  }
  if (!showLogs && runs.some((run) => run.steps.some((step) => step.logs))) {
    lines.push(ui.dim(`  … crane show ${task.id} --events for after-merge logs`));
  }
  return lines;
}
