import { AFTER_MERGE_RESEARCH_HEADING, type AfterMergePlan, type AfterMergeProposal, type NewTask, type Repo, type TaskRunOptions } from "@crane/contracts";
import type { Store } from "@crane/storage";

export interface AfterMergeResearchRequest {
  /** The operator's description of what should happen after each merge. */
  prompt: string;
  research: TaskRunOptions;
  /** The proposal being revised, whose plan and feedback the new research builds on. */
  previous?: Pick<AfterMergeProposal, "plan" | "feedback">;
  feedback?: string;
}

const DISCOVERY = [
  "Discover the commands read-only. Look at package.json scripts, Makefiles, .github/workflows, deploy configuration (cdk.json, serverless.yml, samconfig.toml, Dockerfile, terraform) and the README, and prefer commands the repository already uses.",
  "Do not run builds, deploys, installs, or anything that reaches outside this machine, and do not change files. Reading files is enough.",
].join(" ");

const EXECUTION = [
  "How Crane runs the saved steps: in order, from the repository root of a fresh detached checkout of the merged commit, with lockfile dependencies already installed, under the factory process's environment. Crane stops at the first step that exits non-zero.",
  "Each command must be a concrete, non-interactive shell command: no prompts, no watch modes, no long-running servers, no placeholders to fill in. Don't add a dependency install step unless the deploy needs something beyond the lockfile install.",
  "Never put secrets, tokens or passwords inline. List every environment variable, credential profile (for example AWS_PROFILE) and installed tool the steps need under requirements, and anything destructive, costly or hard to undo under risks.",
].join("\n");

const EXAMPLE: AfterMergePlan = {
  summary: "What the steps do and why these commands",
  steps: [
    { command: "npm run build", purpose: "Build the production bundle" },
    { command: "aws s3 sync dist s3://example-bucket --delete", purpose: "Deploy the bundle" },
  ],
  requirements: ["AWS_PROFILE with write access to example-bucket", "aws CLI v2 on the factory host"],
  risks: ["--delete removes objects that are no longer in the build"],
};

function revisionContext(previous: AfterMergeResearchRequest["previous"], feedback: string | undefined): string[] {
  return [
    previous?.plan ? `Previous plan (replace it with a full revised plan):\n${JSON.stringify(previous.plan)}` : "",
    previous?.feedback.length ? `Earlier operator feedback:\n${previous.feedback.map((f) => f.text).join("\n\n")}` : "",
    feedback ? `New operator feedback:\n${feedback}` : "",
  ];
}

/** Discovery uses the same read-only driver guards, limits, cost ledger and recovery as any research task. */
export function afterMergeResearchTask(store: Store, repo: Repo, request: AfterMergeResearchRequest): NewTask {
  const { prompt, research, previous, feedback } = request;
  return { kind: repo.isFactory ? "factory_feature" : "repo_feature", title: `After merge: ${prompt.slice(0, 100)}`,
    repoId: repo.id, autonomy: "observe", ...research,
    brief: [
      AFTER_MERGE_RESEARCH_HEADING,
      `What the operator wants to happen after each successful merge into ${repo.defaultBranch}:\n${prompt}`,
      DISCOVERY,
      EXECUTION,
      `Repository checks Crane already runs on each task before merging, which need not be repeated:\n${JSON.stringify(store.repoChecks(repo.id))}`,
      ...revisionContext(previous, feedback),
      'In your final crane-report JSON, include "completion" with status "completed" only when the commands are discovered, plus an EXTRA field "afterMergePlan" with this exact shape:',
      JSON.stringify(EXAMPLE),
      "Use 1 to 20 steps, and at most 20 requirements and 20 risks. The operator reviews and may edit the steps before anything runs. If the outcome can't be reached with commands from this repository, or a requirement is unknown, report that completion honestly; do not claim a completed plan.",
    ].filter(Boolean).join("\n\n") };
}
