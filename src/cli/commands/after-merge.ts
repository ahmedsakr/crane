import {
  AFTER_MERGE_EDITORS_LABEL,
  AFTER_MERGE_LABEL,
  AFTER_MERGE_PROPOSAL_STATUS_LABEL,
  actorLabel,
  errorMessage,
  type AfterMergeEditor,
  type AfterMergeProposal,
  type AfterMergeStep,
  type AfterMergeView,
  type Repo,
  type TaskRunOptions,
} from "@crane/contracts";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import * as ui from "../ui.js";
import { collect } from "./shared.js";
import { afterMergeRunSummary } from "./show-after-merge.js";

interface JsonOptions {
  json?: boolean;
}

interface StepsOptions extends TaskRunOptions, JsonOptions {
  discover?: string;
  feedback?: string;
  editStep?: string;
  approve?: boolean;
  enable: boolean;
  discard?: boolean;
  set: string[];
  clear?: boolean;
  on?: boolean;
  off?: boolean;
}

interface EditorOptions extends JsonOptions {
  grant?: string;
  revoke?: string;
}

const RECENT_RUNS = 50;

export function registerAfterMerge(repos: Command, ctx: CliContext): void {
  repos.command("after-merge")
    .description("Show or configure what runs after each successful merge")
    .argument("<repo>")
    .option("--discover <prompt>", "start read-only research for a proposal")
    .option("--driver <driver>", "research agent for --discover")
    .option("--model <model>", "research model (requires --driver)")
    .option("--effort <effort>", "research effort (requires --driver)")
    .option("--feedback <text>", "ask for a revision of the latest proposal")
    .option("--edit-step <n>=<command>", "replace a command in the latest proposal, counting from 1")
    .option("--approve", "save and turn on the latest proposal")
    .option("--no-enable", "save the approved steps with execution off")
    .option("--discard", "discard the latest proposal")
    .option("--set <command>", "replace the saved steps; repeat for each command", collect, [])
    .option("--clear", "remove and turn off the saved steps")
    .option("--on", "turn the saved steps on")
    .option("--off", "turn the saved steps off")
    .option("--json", "print the after-merge settings as JSON")
    .action((name: string, opts: StepsOptions) => withRepo(ctx, name, (repo) => repoSteps(ctx, repo, opts)));
  repos.command("after-merge-editors")
    .description("List or change the repo's after-merge editors")
    .argument("<repo>")
    .option("--grant <username>", "grant an operator after-merge access")
    .option("--revoke <username>", "revoke an operator's after-merge access")
    .option("--json", "print granted editors as JSON")
    .action((name: string, opts: EditorOptions) => withRepo(ctx, name, (repo) => repoEditors(ctx, repo, opts)));
  repos.command("after-merge-runs")
    .description(`List the latest ${RECENT_RUNS} runs, or rerun or cancel a run`)
    .argument("<repo>")
    .argument("[action]", "rerun or cancel")
    .argument("[runId]", "run to rerun or cancel")
    .option("--json", "print run records as JSON")
    .action((name: string, action: string | undefined, runId: string | undefined, opts: JsonOptions) =>
      withRepo(ctx, name, (repo) => repoRuns(ctx, repo, { action, runId, ...opts })));
  repos.command("after-merge-changes")
    .description("Show the repo's after-merge change log")
    .argument("<repo>")
    .option("--json", "print changes as JSON")
    .action((name: string, opts: JsonOptions) => withRepo(ctx, name, (repo) => repoChanges(ctx, repo, opts)));
}

function withRepo({ store }: CliContext, name: string, run: (repo: Repo) => void): void {
  const repo = store.getRepo(name) ?? ui.fail(`No repo called ${name}. See \`crane repos\`.`);
  try {
    run(repo);
  } catch (err) {
    ui.fail(errorMessage(err));
  }
}

function exclusive(...flags: (string | false | undefined)[]): void {
  const used = flags.filter(Boolean);
  if (used.length > 1) throw new Error(`Use only one of ${used.join(", ")}.`);
}

function repoSteps(ctx: CliContext, repo: Repo, opts: StepsOptions): void {
  const { store, actions: { afterMerge }, host } = ctx;
  changeSteps(ctx, repo.id, opts);
  const view = afterMerge.view(host, repo.id);
  const lastRun = store.afterMerge.listForRepo(repo.id, 1)[0] ?? null;
  if (opts.json) {
    printJson({ ...view, lastRun });
    return;
  }
  printSteps(repo, view);
  console.log(ui.section("Latest after-merge run"));
  console.log(lastRun ? afterMergeRunSummary(lastRun) : "  No runs yet.");
}

function changeSteps({ actions: { afterMerge }, host }: CliContext, repoId: string, opts: StepsOptions): void {
  exclusive(
    opts.discover !== undefined && "--discover", opts.feedback !== undefined && "--feedback",
    opts.editStep !== undefined && "--edit-step", opts.approve && "--approve", opts.discard && "--discard",
    opts.set.length > 0 && "--set", opts.clear && "--clear", opts.on && "--on", opts.off && "--off",
  );
  if (!opts.enable && !opts.approve) throw new Error("--no-enable requires --approve.");
  if (opts.discover === undefined && [opts.driver, opts.model, opts.effort].some((value) => value !== undefined)) {
    throw new Error("--driver, --model and --effort require --discover.");
  }
  if (opts.discover !== undefined) {
    const { driver, model, effort } = opts;
    afterMerge.discover(host, repoId, opts.discover, { driver, model, effort });
  } else if (opts.set.length) {
    afterMerge.setSteps(host, repoId, opts.set.map((command) => ({ command, purpose: "Run after a successful merge" })));
  } else if (opts.clear) {
    afterMerge.clear(host, repoId);
  } else if (opts.on || opts.off) {
    afterMerge.setEnabled(host, repoId, Boolean(opts.on));
  } else if (opts.feedback !== undefined || opts.editStep !== undefined || opts.approve || opts.discard) {
    const { proposal } = afterMerge.view(host, repoId);
    if (!proposal) throw new Error("No after-merge proposal. Start one with --discover.");
    changeProposal({ afterMerge, host }, proposal, opts);
  }
}

function changeProposal(
  { afterMerge, host }: { afterMerge: CliContext["actions"]["afterMerge"]; host: CliContext["host"] },
  proposal: AfterMergeProposal,
  opts: StepsOptions,
): void {
  const { id, revision } = proposal;
  if (opts.feedback !== undefined) afterMerge.sendFeedback(host, id, revision, opts.feedback);
  if (opts.editStep !== undefined) afterMerge.editPlan(host, id, revision, editStep(proposal, opts.editStep));
  if (opts.approve) afterMerge.approve(host, id, revision, { enable: opts.enable });
  if (opts.discard) afterMerge.discard(host, id);
}

function editStep(proposal: AfterMergeProposal, value: string): AfterMergeStep[] {
  const match = /^([1-9]\d*)=([\s\S]+)$/.exec(value);
  if (!match?.[2]?.trim()) throw new Error('--edit-step expects a step number and command, such as "1=npm run build".');
  const index = Number(match[1]) - 1;
  const steps = proposal.plan?.steps ?? [];
  if (!steps[index]) throw new Error(`The latest after-merge proposal has no step ${match[1]}.`);
  return steps.map((step, i) => i === index ? { ...step, command: match[2]! } : step);
}

function printSteps(repo: Repo, { config, proposal, editors }: AfterMergeView): void {
  console.log(ui.section(`${AFTER_MERGE_LABEL} for ${repo.name}`));
  console.log(`  ${config.enabled ? "On" : "Off"}`);
  if (!config.steps.length) console.log("  No saved steps.");
  printCommands(config.steps);
  printEditors(editors);
  console.log(ui.section("Latest after-merge proposal"));
  if (!proposal) {
    console.log("  No proposal yet.");
    return;
  }
  console.log(`  ${proposal.id} · ${AFTER_MERGE_PROPOSAL_STATUS_LABEL[proposal.status]} · revision ${proposal.revision}`);
  console.log(`  ${proposal.prompt}`);
  console.log(`  Research: crane show ${proposal.researchTaskId}`);
  if (proposal.error) console.log(`  ${proposal.error}`);
  if (proposal.plan) {
    console.log(`  ${proposal.plan.summary}`);
    printCommands(proposal.plan.steps);
    for (const requirement of proposal.plan.requirements) console.log(`  Requires: ${requirement}`);
    for (const risk of proposal.plan.risks) console.log(`  Risk: ${risk}`);
  }
}

function printCommands(steps: AfterMergeStep[]): void {
  for (const [i, step] of steps.entries()) {
    console.log(`  ${i + 1}. ${step.command}\n     ${step.purpose}`);
  }
}

function printEditors(editors: AfterMergeEditor[]): void {
  console.log(ui.section(AFTER_MERGE_EDITORS_LABEL));
  console.log("  The host and admins can edit.");
  if (!editors.length) console.log("  No additional editors.");
  for (const editor of editors) console.log(`  ${editor.username} · ${editor.name}`);
}

function repoEditors({ actions: { afterMerge }, store, host }: CliContext, repo: Repo, opts: EditorOptions): void {
  exclusive(opts.grant !== undefined && "--grant", opts.revoke !== undefined && "--revoke");
  let editors: AfterMergeEditor[];
  if (opts.grant !== undefined) editors = afterMerge.grantEditor(host, repo.id, opts.grant);
  else if (opts.revoke !== undefined) editors = afterMerge.revokeEditor(host, repo.id, opts.revoke);
  else editors = store.afterMerge.editors(repo.id);
  if (opts.json) printJson(editors);
  else printEditors(editors);
}

interface RunOptions extends JsonOptions {
  action?: string;
  runId?: string;
}

function repoRuns({ actions: { afterMerge }, store, host }: CliContext, repo: Repo, opts: RunOptions): void {
  const { action, runId } = opts;
  if (action !== undefined) {
    if ((action !== "rerun" && action !== "cancel") || !runId) {
      throw new Error("Use rerun <runId> or cancel <runId> after the repo name.");
    }
    const original = store.afterMerge.getRun(runId);
    if (original?.repoId !== repo.id) throw new Error(`No after-merge run ${runId} for ${repo.name}.`);
    const run = action === "rerun" ? afterMerge.rerun(host, runId) : afterMerge.cancel(host, runId);
    if (opts.json) printJson(run);
    else console.log(afterMergeRunSummary(run));
    return;
  }
  const runs = store.afterMerge.listForRepo(repo.id, RECENT_RUNS);
  if (opts.json) printJson(runs);
  else {
    console.log(ui.section(`After-merge runs for ${repo.name}`, runs.length));
    for (const run of runs) console.log(afterMergeRunSummary(run));
    if (!runs.length) console.log("  No runs yet.");
  }
}

function repoChanges({ store }: CliContext, repo: Repo, opts: JsonOptions): void {
  const changes = store.afterMerge.changes(repo.id, -1);
  if (opts.json) printJson(changes);
  else {
    console.log(ui.section(`After-merge changes for ${repo.name}`, changes.length));
    for (const { at, by, detail } of changes) console.log(`  ${at} · ${by ? actorLabel(by) : "Unknown actor"} · ${detail}`);
    if (!changes.length) console.log("  No changes yet.");
  }
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}
