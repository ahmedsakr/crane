import assert from "node:assert/strict";
import test from "node:test";
import { promptVariants, totalChars } from "./support/prompt-variants.ts";

// Recorded with scripts/prompt-sizes.ts. Lower these after intentional reductions.
const baselines = {
  "Claude write": 65597,
  "Claude investigate-only": 11929,
  "Conflict resolution edit": 55016,
  "Conflict resolution validate": 58922,
  fix_checks: 58530,
  "Claude resume": 58113,
  "Codex first message": 65296,
  "Codex resume": 51023,
  "Post-mortem": 39423,
  "Goal research": 3321,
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

test("the budget permits exactly 5% growth and rejects the next character", () => {
  assertWithinBudget(2100, 2000);
  assert.throws(() => assertWithinBudget(2101, 2000), /2101 characters exceed the 2100-character budget/);
});
