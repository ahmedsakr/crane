import type { RunContext, SiblingTask } from "@crane/agent-protocol";
import type { CommandEvidence, Repo, Task, TaskEvent } from "@crane/contracts";

const timestamp = "2026-01-01T10:00:00.000Z";
const cwd = "/factory/worktrees/t-budget";

export const promptChecks = ["npm run typecheck", "npm test"];

export const promptRepo: Repo = {
  id: "repo-crane",
  name: "crane",
  path: "/factory/crane",
  defaultBranch: "main",
  isFactory: true,
  addedAt: timestamp,
};

export const promptTask: Task = {
  id: "t-budget",
  kind: "factory_feature",
  title: "Measure agent prompt sizes",
  brief: "Measure how much context Crane sends on agent runs. Use deterministic fixtures to compare prompt sizes across changes. Report each section separately and add a regression test for the overall size of each variant.",
  repoId: promptRepo.id,
  autonomy: "propose",
  status: "running",
  agentId: "a-jib",
  branch: "crane/measure-agent-prompt-sizes-budget",
  worktree: cwd,
  sessionId: null,
  driver: "claude-code",
  runnerId: null,
  model: null,
  effort: null,
  driverSettings: null,
  assignee: null,
  postmortemOf: null,
  preApprovedAt: timestamp,
  prerequisites: ["t-foundation"],
  prerequisitesWaivedAt: null,
  acceptance: ["Print the total and per-section prompt sizes.", "Detect regressions in the total size of each variant."],
  acceptanceChecks: promptChecks,
  lookouts: ["improvements", "refactoring"],
  report: null,
  costUsd: 0,
  createdAt: timestamp,
  createdBy: null,
  scheduledAt: null,
  scheduleId: null,
  followUpOf: null,
  followUpFinding: null,
  startedAt: timestamp,
  finishedAt: null,
};

function commandEvidence(): CommandEvidence[] {
  return Array.from({ length: 50 }, (_, id) => {
    const interrupted = id >= 48;
    return {
      commandId: `cmd-${id}`,
      itemId: `item-${id}`,
      sessionId: "session-prompt-budget-fixture",
      command: "node --import tsx --test " + Array.from({ length: 15 }, (_, file) =>
        `test/agent-prompt-fixture-${id}-scenario-${file}.test.ts`).join(" "),
      truncated: false,
      status: interrupted ? "interrupted" : "completed",
      exitCode: interrupted ? null : 0,
    };
  });
}

function refusal(id: number): TaskEvent {
  const reason = "The command was outside the repository's configured allowlist. " +
    "The operator can review the recorded call before allowing a rule for future runs.";
  return {
    id,
    taskId: promptTask.id,
    ts: timestamp,
    type: "blocked",
    message: "The shell tool refused this command while preparing the candidate for validation.",
    data: {
      tool: "Bash",
      command: "node --import tsx scripts/compare-prompt-fixtures.ts " + Array.from({ length: 14 }, (_, file) =>
        `test/support/fixtures/agent-run-${id}-scenario-${file}.json`).join(" "),
      refusal: { source: "claude-code.tool_result", reason },
    },
  };
}

export function promptContext(): RunContext {
  return {
    task: promptTask,
    repo: promptRepo,
    cwd,
    signal: new AbortController().signal,
    emit: () => {},
    checks: promptChecks,
    commandAccess: "most",
    craneCli: "/factory/crane/bin/crane.js",
    logDirectory: `${cwd}/.crane-logs-budget`,
    prerequisites: [{ id: "t-foundation", title: "Build the agent driver foundation", status: "merged", met: true }],
    // Keep the queued and branch-carrying rows from the original measurement fixture.
    siblingTasks: Array.from({ length: 40 }, (_, id): SiblingTask => ({
      id: `t-sibling-${id}`,
      title: `Review the prompt and validation behavior for agent scenario ${id}`,
      status: id % 2 === 0 ? "approved" : "queued",
      branch: id % 2 === 0 && id % 4 !== 0 ? `crane/review-agent-scenario-${id}` : null,
      hasCommits: id % 2 === 0 && id % 4 !== 0,
    })).filter(({ status, branch }) => status !== "approved" || branch !== null),
    commandEvidence: commandEvidence(),
    priorRefusals: Array.from({ length: 20 }, (_, id) => refusal(id + 1)),
  };
}

export function postmortemHistory(): TaskEvent[] {
  return Array.from({ length: 240 }, (_, id) => {
    if (id % 2 === 0) return refusal(id + 1);
    return {
      id: id + 1,
      taskId: promptTask.id,
      ts: timestamp,
      type: "tool",
      message: `Read the validation output for scenario ${id}`,
      data: {
        tool: "Bash",
        command: "npm test",
        output: Array.from({ length: 18 }, (_, line) =>
          `ok ${line + 1} - prompt fixture ${id} contains the expected guidance`).join("\n"),
      },
    };
  });
}
