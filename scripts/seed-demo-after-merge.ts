import { execFileSync } from "node:child_process";
import type { AfterMergePlan, EventActor, OperatorProfile, Repo } from "@crane/contracts";
import type { OperatorActions } from "@crane/factory/actions";
import type { Store } from "@crane/storage";

const host = { kind: "host", name: "Demo host" } as const;
const prompt = "Build the storefront and publish the output after each merge";
const plan: AfterMergePlan = {
  summary: "Build the storefront first and publish the build only if it succeeds.",
  steps: [
    { command: "printf 'Storefront build complete\\n'", purpose: "Build the storefront assets (demo)." },
    { command: "printf 'Published storefront assets\\n'", purpose: "Publish the built assets (demo)." },
  ],
  requirements: ["Write access to the storefront deployment destination."],
  risks: ["Publishing replaces the currently served storefront assets."],
};

/** Opt in so the regular demo and existing screenshot fixture still open without signing in. */
async function demoOperators(actions: OperatorActions) {
  if (process.env.CRANE_DEMO_AFTER_MERGE_ACCOUNTS !== "1") return null;
  const password = process.env.CRANE_DEMO_AFTER_MERGE_PASSWORD;
  if (!password) throw new Error("Set CRANE_DEMO_AFTER_MERGE_PASSWORD for these disposable demo accounts");
  const add = (username: string, name: string, role: OperatorProfile["role"]) =>
    actions.addOperator(host, { username, name, role, password });
  const admin = await add("demo-admin", "Sam", "admin");
  await add("demo-editor", "Robin", "operator");
  const viewer = await add("demo-viewer", "Kai", "operator");
  return {
    admin: { kind: "operator", id: admin.id, name: admin.name } as const,
    viewer: { kind: "operator", id: viewer.id, name: viewer.name } as const,
  };
}

function seedRun(store: Store, repo: Repo, taskId: string, passed: boolean) {
  const commit = execFileSync("git", ["rev-parse", repo.defaultBranch], { cwd: repo.path, encoding: "utf8" }).trim();
  store.addEvent(taskId, "status", `Merged into ${repo.defaultBranch}`, { merge: { commit, head: commit } });
  const run = store.afterMerge.enqueue(repo.id, taskId, commit, plan.steps);
  store.afterMerge.claimNext();
  store.afterMerge.recordStep(run.id, { command: plan.steps[0]!.command, status: "passed",
    exitCode: 0, logs: "Storefront build complete\n", durationMs: 230 });
  store.afterMerge.recordStep(run.id, { command: plan.steps[1]!.command, status: passed ? "passed" : "failed",
    exitCode: passed ? 0 : 1, logs: passed ? "Published storefront assets\n" : "Publish destination rejected the request\n", durationMs: 580 });
  store.afterMerge.finish(run.id, passed ? "passed" : "failed", passed ? null : "Publish exited with code 1");
}

function seedProposal(store: Store, actions: OperatorActions, repo: Repo, creator: EventActor) {
  const state = process.env.CRANE_DEMO_AFTER_MERGE_PROPOSAL;
  if (!state) return;
  const proposal = actions.afterMerge.discover(creator, repo.id, prompt, { driver: "simulated" });
  if (state === "review") {
    store.updateTask(proposal.researchTaskId, { status: "done", report: {
      summary: plan.summary, findings: [], changedFiles: [], afterMergePlan: plan,
      completion: { status: "completed", reason: "Demo plan ready for review", evidence: "Seeded demo data" },
    } });
  } else if (state === "blocked") {
    store.updateTask(proposal.researchTaskId, { status: "failed" });
  }
}

export async function seedAfterMerge(store: Store, actions: OperatorActions, repo: Repo, passedTaskId: string) {
  const operators = await demoOperators(actions);
  const saver = operators?.admin ?? host;
  actions.afterMerge.setSteps(saver, repo.id, plan.steps);
  actions.afterMerge.setEnabled(saver, repo.id, true);
  if (operators) actions.afterMerge.grantEditor(operators.admin, repo.id, "demo-editor");
  seedProposal(store, actions, repo, operators?.viewer ?? host);
  seedRun(store, repo, passedTaskId, true);
  const title = "Update the storefront checkout heading";
  const failed = store.createTask({ kind: "repo_feature", title, brief: title, repoId: repo.id, autonomy: "propose" });
  store.updateTask(failed.id, { status: "merged", finishedAt: new Date().toISOString() });
  seedRun(store, repo, failed.id, false);
}
