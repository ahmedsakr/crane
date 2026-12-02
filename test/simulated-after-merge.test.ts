import { test } from "node:test";
import assert from "node:assert/strict";
import { AFTER_MERGE_RESEARCH_HEADING, validateAfterMergePlan, type Task } from "@crane/contracts";
import { SimulatedDriver } from "../packages/agent-drivers/src/simulated.ts";

function run(task: Partial<Task>) {
  return new SimulatedDriver(0).run({ task: { id: "t-am", kind: "repo_feature", autonomy: "observe", ...task } as Task, repo: null,
    cwd: "/repos/shop", signal: new AbortController().signal, emit: () => {} });
}

test("simulated driver: after-merge research returns a labelled build and deploy plan that validates", async () => {
  const result = await run({ brief: `${AFTER_MERGE_RESEARCH_HEADING}\n\nDeploy with the aws cli` });
  assert.match(result.report.summary, /Simulated/);
  assert.equal(result.report.completion?.status, "completed");
  assert.equal(result.report.goalPlan, undefined);
  const plan = validateAfterMergePlan(result.report.afterMergePlan);
  assert.equal(plan.steps.length, 2);
  assert.match(plan.steps[0]!.purpose, /build/i);
  assert.match(plan.steps[1]!.purpose, /deploy/i);
  assert.ok(plan.steps.every((step) => step.command.startsWith("echo ")), "saving the demo steps can't do harm");
  assert.ok(plan.requirements.length > 0);
});
