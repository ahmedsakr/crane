import assert from "node:assert/strict";
import test from "node:test";
import { promptContext } from "./support/prompt-fixtures.ts";
import { promptVariants, totalChars } from "./support/prompt-variants.ts";

// Recorded with scripts/prompt-sizes.ts. Lower these after intentional reductions.
const baselines = {
  "Claude write": 35889,
  "Claude investigate-only": 11929,
  "Conflict resolution edit": 25308,
  "Conflict resolution validate": 29214,
  fix_checks: 28822,
  "Claude resume": 28410,
  "Codex first message": 35588,
  "Codex resume": 21320,
  "Post-mortem": 39423,
  "Goal research": 3321,
  "After-merge research": 2290,
} satisfies Record<keyof ReturnType<typeof promptVariants>, number>;

function assertWithinBudget(chars: number, baseline: number) {
  const limit = Math.floor(baseline * 105 / 100);
  assert.ok(chars <= limit,
    `${chars} characters exceed the ${limit}-character budget (baseline ${baseline} + 5%). Run node --import tsx scripts/prompt-sizes.ts for the breakdown.`);
}

const variants = promptVariants();
for (const name of Object.keys(baselines) as (keyof typeof baselines)[]) {
  test(`${name} stays within its prompt budget`, () => {
    assertWithinBudget(totalChars(variants[name]), baselines[name]);
  });
}

test("50 command records and 20 refusals fit the smaller section budgets", () => {
  const context = promptContext();
  assert.equal(context.commandEvidence?.length, 50);
  assert.equal(context.priorRefusals?.length, 20);
  for (const name of ["Claude write", "Claude resume", "Codex first message", "Codex resume"] as const) {
    const briefs = variants[name].flatMap((section) => section.briefs);
    const evidence = briefs.find(({ label }) => label === "Command evidence")?.chars;
    const refusals = briefs.find(({ label }) => label === "Prior refusals")?.chars;
    // The breakdown also counts the two-character separator after each brief.
    assert.ok(evidence && evidence <= 12002, name + " command evidence: " + evidence);
    assert.ok(refusals && refusals <= 8002, name + " prior refusals: " + refusals);
  }
});

test("the budget permits exactly 5% growth and rejects the next character", () => {
  assertWithinBudget(2100, 2000);
  assert.throws(() => assertWithinBudget(2101, 2000), /2101 characters exceed the 2100-character budget/);
});
