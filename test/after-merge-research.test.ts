import { test } from "node:test";
import assert from "node:assert/strict";
import { AFTER_MERGE_RESEARCH_HEADING, validateAfterMergePlan, type AfterMergePlan } from "@crane/contracts";
import { Store } from "@crane/storage";
import { afterMergeResearchTask } from "../packages/factory/src/after-merge-research.ts";

const prompt = "Build the web app and deploy it to S3 with the aws cli. ".repeat(3).trim();
const plan: AfterMergePlan = {
  summary: "Build then sync to S3",
  steps: [{ command: "npm run build", purpose: "Build" }, { command: "aws s3 sync dist s3://shop-web", purpose: "Deploy" }],
  requirements: ["AWS_PROFILE=shop-deploy"], risks: ["Overwrites the live site"],
};

function setup(isFactory = false) {
  const store = new Store(":memory:");
  const repo = store.addRepo({ path: "/repos/shop", name: "shop" });
  store.setRepoChecks(repo.id, ["npm run lint", "npm test"]);
  return { store, repo: { ...repo, isFactory } };
}

test("after-merge research: an investigate-only task that states the prompt, the safety rules and the plan shape", () => {
  const { store, repo } = setup();
  try {
    const task = afterMergeResearchTask(store, repo, { prompt, research: { driver: "codex", model: null, effort: "high" } });
    assert.equal(task.autonomy, "observe");
    assert.equal(task.kind, "repo_feature");
    assert.equal(task.repoId, repo.id);
    assert.deepEqual([task.driver, task.model, task.effort], ["codex", null, "high"]);
    assert.equal(task.title, `After merge: ${prompt.slice(0, 100)}`);
    const { brief } = task;
    assert.ok(brief.startsWith(`${AFTER_MERGE_RESEARCH_HEADING}\n`), "the simulated driver recognizes the heading");
    assert.ok(brief.includes(prompt));
    for (const source of ["package.json", "Makefile", ".github/workflows", "cdk.json", "serverless.yml", "samconfig.toml", "Dockerfile", "terraform", "README"]) {
      assert.ok(brief.includes(source), source);
    }
    assert.match(brief, /Do not run builds, deploys, installs, or anything that reaches outside this machine/);
    assert.match(brief, /in order, from the repository root of a fresh detached checkout of the merged commit, with lockfile dependencies already installed, under the factory process's environment/);
    assert.match(brief, /stops at the first step/);
    assert.match(brief, /non-interactive/);
    assert.match(brief, /Never put secrets.*inline.*AWS_PROFILE.*requirements/s);
    assert.ok(brief.includes(JSON.stringify(["npm run lint", "npm test"])), "lists the configured checks");
    assert.match(brief, /EXTRA field "afterMergePlan"/);
    const example = brief.split("\n\n").find((part) => part.startsWith('{"summary"'));
    assert.ok(example, "includes a compact JSON example");
    assert.deepEqual(Object.keys(JSON.parse(example)), ["summary", "steps", "requirements", "risks"]);
    validateAfterMergePlan(JSON.parse(example));
    assert.doesNotMatch(brief, /Previous plan|operator feedback/);
  } finally { store.close(); }
});

test("after-merge research: a revision carries the previous plan and every feedback entry", () => {
  const { store, repo } = setup(true);
  try {
    const feedback = [{ text: "Use the staging profile", at: "2026-12-01T00:00:00.000Z", by: null },
      { text: "Skip the CloudFront invalidation", at: "2026-12-01T00:05:00.000Z", by: null }];
    const task = afterMergeResearchTask(store, repo, { prompt, research: {}, previous: { plan, feedback }, feedback: "Add a smoke test" });
    assert.equal(task.kind, "factory_feature");
    assert.ok(task.brief.includes(`Previous plan (replace it with a full revised plan):\n${JSON.stringify(plan)}`));
    assert.ok(task.brief.includes("Earlier operator feedback:\nUse the staging profile\n\nSkip the CloudFront invalidation"));
    assert.ok(task.brief.includes("New operator feedback:\nAdd a smoke test"));
    const blocked = afterMergeResearchTask(store, repo, { prompt, research: {}, previous: { plan: null, feedback: [] } });
    assert.doesNotMatch(blocked.brief, /Previous plan|operator feedback/, "a blocked proposal with no plan or feedback adds nothing");
  } finally { store.close(); }
});
