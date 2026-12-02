import type { AgentJob, RunContext } from "@crane/agent-protocol";
import { Store } from "@crane/storage";
import { codexPrompt } from "../../packages/agent-drivers/src/codex.js";
import { craneCliCommand } from "../../packages/agent-drivers/src/crane-cli.js";
import { resumePrompt, systemPrompt, userPrompt, type PromptOptions } from "../../packages/agent-drivers/src/prompts.js";
import { afterMergeResearchTask } from "../../packages/factory/src/after-merge-research.js";
import { goalResearchTask } from "../../packages/factory/src/goals.js";
import { postmortemBrief, postmortemPrompt } from "../../packages/storage/src/postmortem.js";
import { postmortemHistory, promptChecks, promptContext, promptRepo, promptTask } from "./prompt-fixtures.ts";
import { afterMergeBoundaries, briefSizes, goalBoundaries, resumeBoundaries, systemBoundaries, userBoundaries } from "./prompt-sections.ts";

type BriefBoundaries = Parameters<typeof briefSizes>[2];
type PromptSection = ReturnType<typeof section>;

function section(label: string, prompt: string, firstLabel: string, boundaries: BriefBoundaries) {
  return { label, chars: prompt.length, briefs: briefSizes(prompt, firstLabel, boundaries) };
}

const checkpoint = "1c5ba00781c5ba00781c5ba00781c5ba00781c5ba";
const conflictEdit = {
  kind: "resolve_conflicts", phase: "edit", base: "origin/main", files: ["package-lock.json", "scripts/tasks.ts"],
} satisfies AgentJob;
const conflictValidate = {
  ...conflictEdit, phase: "validate", checkpoint, deferredDependencies: ["package-lock.json"],
} satisfies AgentJob;
const fixChecks = {
  kind: "fix_checks", base: "origin/main", commit: checkpoint,
  failures: [{
    command: "npm test", exitCode: 1,
    logs: "not ok 12 - measures the first message\n  AssertionError: expected a system brief\n# pass 11\n# fail 1",
  }],
} satisfies AgentJob;

// Fixed installation paths keep the measurements identical across checkouts.
const checkHandle = "node '/factory/crane/packages/agent-drivers/dist/check-handle.js'";

function claudeSections(ctx: RunContext, resume = false): PromptSection[] {
  const inspect = ctx.task.autonomy === "observe" && !ctx.job;
  const opts = {
    checks: ctx.checks, commandAccess: ctx.commandAccess, checkHandle: inspect ? undefined : checkHandle,
    craneCli: craneCliCommand(ctx.craneCli) ?? undefined,
  };
  const system = systemPrompt(ctx.task, ctx.repo, ctx.job, opts);
  return [
    section("System prompt", system, "Role", systemBoundaries(opts, inspect)),
    resume
      ? section("Resume prompt", resumePrompt(ctx), "Session recovery", resumeBoundaries(opts))
      : section("User prompt", userPrompt(ctx.task, ctx.job, ctx), "Task brief", userBoundaries),
  ];
}

function codexFirstSections(ctx: RunContext): PromptSection[] {
  // Codex sends the Crane system brief and user prompt in one message.
  const message = codexPrompt(ctx);
  const separator = "\n\n---\n\n";
  const boundary = message.indexOf(separator);
  if (boundary === -1) throw new Error("Expected the separator between Codex's system brief and user prompt");
  const opts: PromptOptions = { agentCommits: false, sandboxed: true, checks: ctx.checks };
  return [
    section("System brief in user message", message.slice(0, boundary), "Role", systemBoundaries(opts)),
    { label: "Message separator", chars: separator.length, briefs: [] },
    section("User prompt", message.slice(boundary + separator.length), "Task brief", userBoundaries),
  ];
}

function goalResearchBrief(): string {
  const store = new Store(":memory:");
  try {
    const repo = store.addRepo(promptRepo);
    store.setRepoChecks(repo.id, promptChecks);
    return goalResearchTask(store, repo, {
      outcome: "Reduce the context Crane sends to agents while preserving safety and validation.",
      research: { driver: "claude-code" },
    }).brief;
  } finally {
    store.close();
  }
}

function afterMergeResearchBrief(): string {
  const store = new Store(":memory:");
  try {
    const repo = store.addRepo(promptRepo);
    store.setRepoChecks(repo.id, promptChecks);
    return afterMergeResearchTask(store, repo, {
      prompt: "Build the web app and deploy the bundle to S3 and CloudFront after each merge.",
      research: { driver: "claude-code" },
    }).brief;
  } finally {
    store.close();
  }
}

export function promptVariants() {
  const ctx = promptContext();
  const observe = {
    ...ctx, logDirectory: undefined, commandEvidence: undefined, priorRefusals: undefined, prerequisites: undefined,
    task: { ...ctx.task, autonomy: "observe", branch: null, worktree: null, prerequisites: [], acceptanceChecks: [], preApprovedAt: null },
  } satisfies RunContext;
  const source = {
    ...promptTask, status: "merged",
    report: { summary: "Added deterministic prompt-size measurements.", findings: [], changedFiles: ["scripts/prompt-sizes.ts"] },
  } satisfies RunContext["task"];
  const postmortem = {
    ...observe, checks: undefined, siblingTasks: undefined,
    task: {
      ...observe.task, id: "t-postmortem", postmortemOf: source.id, title: `Post-mortem: ${source.title}`,
      brief: postmortemBrief(source), acceptance: [], lookouts: [],
    },
    postmortemPrompt: postmortemPrompt(source, postmortemHistory()),
  } satisfies RunContext;
  return {
    "Claude write": claudeSections(ctx),
    "Claude investigate-only": claudeSections(observe),
    "Conflict resolution edit": claudeSections({ ...ctx, job: conflictEdit }),
    "Conflict resolution validate": claudeSections({ ...ctx, job: conflictValidate }),
    fix_checks: claudeSections({ ...ctx, job: fixChecks }),
    "Claude resume": claudeSections(ctx, true),
    "Codex first message": codexFirstSections(ctx),
    "Codex resume": [section("Resume prompt", codexPrompt(ctx, "session-budget"), "Session recovery", resumeBoundaries({}))],
    "Post-mortem": claudeSections(postmortem),
    "Goal research": [section("Goal research brief", goalResearchBrief(), "Heading", goalBoundaries)],
    "After-merge research": [section("After-merge research brief", afterMergeResearchBrief(), "Heading", afterMergeBoundaries)],
  };
}

export function totalChars(sections: readonly PromptSection[]): number {
  return sections.reduce((sum, { chars }) => sum + chars, 0);
}
