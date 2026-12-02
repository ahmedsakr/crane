import {
  AUTONOMY_BRIEF, FILE_EDIT_BRIEF, KIND_BRIEF, SANDBOX_BRIEF, SANDBOXED_AUTONOMY_BRIEF,
  blockedBrief, checkHandleBrief, screenshotBrief, validationBrief,
} from "../../packages/agent-drivers/src/prompt-briefs.js";
import { craneCliBrief } from "../../packages/agent-drivers/src/crane-cli.js";
import type { PromptOptions } from "../../packages/agent-drivers/src/prompts.js";

type Boundary = [label: string, prefix: string];

const contextBoundaries: Boundary[] = [
  ["Visual decision", "## Current visual-decision context"],
  ["Command logs", "## Command logs"],
  ["Dependency problem", "## Dependencies are not ready"],
  ["Command evidence", "## Recorded command evidence"],
  ["Prior refusals", "## Prior refusals for this task"],
  ["Prerequisites", "## Prerequisites"],
  ["Acceptance criteria", "## Acceptance criteria"],
  ["Acceptance checks", "## Checks Crane must see pass"],
  ["Lookouts", "## Also look for"],
  ["Sibling tasks", "## Other recent tasks in this repository"],
];

export const userBoundaries: Boundary[] = [
  ...contextBoundaries,
  ["Merge candidate", "Merging "],
  ["Merge candidate", "Validate resolution checkpoint "],
  ["Failed check logs", "## `"],
  ["Original task", "## The original task"],
  ["Post-mortem instructions", "Evaluate the execution of successfully merged task "],
  ["Post-mortem source brief", "Original brief:\n"],
  ["Post-mortem final report", "Final report:\n"],
  ["Post-mortem friction", "Blocked calls and errors:\n"],
  ["Post-mortem activity", "Activity history:\n"],
];

export const goalBoundaries: Boundary[] = [
  ["Desired outcome", "Desired outcome:\n"],
  ["Research instructions", "Research the repository"],
  ["Agent catalog", "Configured agents and supported efforts"],
  ["Configured checks", "Repository checks Crane runs itself"],
  ["Goal plan format", 'In your final crane-report JSON'],
];

export const afterMergeBoundaries: Boundary[] = [
  ["Operator prompt", "What the operator wants"],
  ["Discovery rules", "Discover the commands read-only"],
  ["Execution rules", "How Crane runs the saved steps"],
  ["Configured checks", "Repository checks Crane already runs"],
  ["Previous plan", "Previous plan"],
  ["Operator feedback", "Earlier operator feedback"],
  ["Operator feedback", "New operator feedback"],
  ["Plan format", 'In your final crane-report JSON'],
];

export function systemBoundaries(opts: PromptOptions, inspect = false): Boundary[] {
  return [
    ...Object.values(KIND_BRIEF).map((prefix): Boundary => ["Task kind", prefix]),
    ...Object.values(AUTONOMY_BRIEF).map((prefix): Boundary => ["Autonomy", prefix]),
    ...Object.values(SANDBOXED_AUTONOMY_BRIEF).map((prefix): Boundary => ["Autonomy", prefix]),
    ["Repository", "Target repository: "],
    ["Merge job", "The operator approved a task"],
    ["Merge checkpoint", "Crane saved the resolved merge"],
    ["Merge instructions", "How to resolve:"],
    ["Merge instructions", "How to fix:"],
    ["Deferred dependencies", "Dependencies:"],
    ["Deferred dependencies", "Dependency preparation and validation are deferred"],
    ["Narration", "Narrate briefly"],
    ["Blocked commands", blockedBrief({ ...opts, inspect })],
    ["Sandbox", SANDBOX_BRIEF],
    ["Validation", validationBrief(opts.checkHandle)],
    ["Validation", "Do not start validation in this editing phase."],
    ["Configured checks", "After you finish, Crane runs these checks itself,"],
    ["Check handle", checkHandleBrief(opts.checkHandle)],
    ["Crane CLI", craneCliBrief(opts.craneCli)],
    ["File edits", FILE_EDIT_BRIEF],
    // The factory repository's first paragraph extends the generic one.
    ["Screenshots", screenshotBrief(false).split("\n\n")[0]!],
    ["Screenshots", "Capture any required screenshots in the validation phase"],
    ["Report instructions", "When you are finished, end your final message"],
  ];
}

export const resumeBoundaries = (opts: PromptOptions): Boundary[] => [
  ...contextBoundaries, ...systemBoundaries(opts),
];

/** Group paragraphs under each brief's first paragraph. Assign separators to the preceding brief. */
export function briefSizes(prompt: string, firstLabel: string, boundaries: Boundary[]) {
  const paragraphs = prompt.split("\n\n");
  const sections = new Map<string, number>();
  let label = firstLabel;
  for (const [index, paragraph] of paragraphs.entries()) {
    label = boundaries.find(([, prefix]) => prefix && paragraph.startsWith(prefix))?.[0] ?? label;
    const separatorChars = index < paragraphs.length - 1 ? 2 : 0;
    sections.set(label, (sections.get(label) ?? 0) + paragraph.length + separatorChars);
  }
  return [...sections].map(([label, chars]) => ({ label, chars }));
}
