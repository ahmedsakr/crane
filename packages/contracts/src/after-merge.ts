import type { EventActor } from "./access.js";

export interface AfterMergeStep {
  command: string;
  purpose: string;
}

export interface AfterMergeConfig {
  repoId: string;
  enabled: boolean;
  prompt: string | null;
  steps: AfterMergeStep[];
  savedAt: string | null;
  savedBy: EventActor | null;
}

export interface AfterMergePlan {
  summary: string;
  steps: AfterMergeStep[];
  requirements: string[];
  risks: string[];
}

export interface AfterMergeProposal {
  id: string;
  repoId: string;
  revision: number;
  prompt: string;
  status: "researching" | "needs_review" | "blocked" | "saved" | "discarded";
  researchTaskId: string;
  plan: AfterMergePlan | null;
  feedback: { text: string; at: string; by: EventActor | null }[];
  error: string | null;
  createdBy: EventActor | null;
  createdAt: string;
  updatedAt: string;
}

export interface AfterMergeRun {
  id: string;
  repoId: string;
  taskId: string;
  commit: string;
  status: "queued" | "running" | "passed" | "failed" | "interrupted" | "superseded" | "cancelled";
  steps: AfterMergeStepResult[];
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export interface AfterMergeStepResult {
  command: string;
  status: "passed" | "failed" | "skipped";
  exitCode: number | null;
  logs: string;
  durationMs: number;
}

export interface AfterMergeEditor {
  operatorId: string;
  username: string;
  name: string;
  grantedBy: EventActor | null;
  grantedAt: string;
}

export interface AfterMergeChange {
  id: string;
  repoId: string;
  at: string;
  by: EventActor | null;
  action: "saved" | "edited" | "cleared" | "enabled" | "disabled" | "granted" | "revoked" | "discarded" | "rerun" | "cancelled";
  detail: string;
}

export interface AfterMergeView {
  config: AfterMergeConfig;
  proposal: AfterMergeProposal | null;
  editors: AfterMergeEditor[];
  canChange: boolean;
  canManageEditors: boolean;
  recentChanges: AfterMergeChange[];
}

export const AFTER_MERGE_LABEL = "After-merge steps";
export const AFTER_MERGE_EDITORS_LABEL = "After-merge editors";
/** First line of every after-merge discovery brief, which the simulated driver recognizes. */
export const AFTER_MERGE_RESEARCH_HEADING = "Crane after-merge research";

export const AFTER_MERGE_PROPOSAL_STATUS_LABEL = {
  researching: "Researching",
  needs_review: "Needs review",
  blocked: "Blocked",
  saved: "Saved",
  discarded: "Discarded",
} as const satisfies Record<AfterMergeProposal["status"], string>;

export const AFTER_MERGE_RUN_STATUS_LABEL = {
  queued: "Queued",
  running: "Running",
  passed: "Passed",
  failed: "Failed",
  interrupted: "Interrupted",
  superseded: "Superseded",
  cancelled: "Cancelled",
} as const satisfies Record<AfterMergeRun["status"], string>;

export const AFTER_MERGE_STEP_STATUS_LABEL = {
  passed: "Passed",
  failed: "Failed",
  skipped: "Skipped",
} as const satisfies Record<AfterMergeStepResult["status"], string>;

export const AFTER_MERGE_CHANGE_ACTION_LABEL = {
  saved: "Saved",
  edited: "Edited",
  cleared: "Cleared",
  enabled: "Enabled",
  disabled: "Disabled",
  granted: "Granted",
  revoked: "Revoked",
  discarded: "Discarded",
  rerun: "Rerun",
  cancelled: "Cancelled",
} as const satisfies Record<AfterMergeChange["action"], string>;

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, max: number): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed || trimmed.length > max) throw new Error(`${label} must be text between 1 and ${max} characters`);
  return trimmed;
}

function texts(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length > 20) throw new Error(`${label} must be a list of at most 20 entries`);
  return [...new Set(Array.from(value, (entry, index) => text(entry, `${label} entry ${index + 1}`, 500)))];
}

/** Validate the ordered steps in both discovery plans and manual edits. */
export function validateAfterMergeSteps(raw: unknown): AfterMergeStep[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) {
    throw new Error("After-merge steps must be a list of 1 to 20 steps");
  }
  return Array.from(raw, (value, index) => {
    const label = `Step ${index + 1}`;
    const { command, purpose } = record(value, label);
    if (typeof command !== "string" || !command.trim() || command.length > 2000) {
      throw new Error(`${label} command must be text between 1 and 2000 characters`);
    }
    if (/\p{Cc}/u.test(command)) throw new Error(`${label} command must not contain control characters`);
    if (typeof purpose !== "string" || purpose.length > 500) {
      throw new Error(`${label} purpose must be text of at most 500 characters`);
    }
    // Even trailing spaces can be significant to the shell, for example when escaped.
    return { command, purpose: purpose.trim() };
  });
}

/** Validate untrusted research output before storing it as a proposal plan. */
export function validateAfterMergePlan(raw: unknown): AfterMergePlan {
  const value = record(raw, "After-merge plan");
  const steps = validateAfterMergeSteps(value.steps);
  return {
    summary: text(value.summary, "Plan summary", 4000),
    steps,
    requirements: texts(value.requirements, "Requirements"),
    risks: texts(value.risks, "Risks"),
  };
}
