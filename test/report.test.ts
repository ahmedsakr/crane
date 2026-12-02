import { test } from "node:test";
import assert from "node:assert/strict";
import { parseReport } from "@crane/agent-protocol";

test("report: preserves unvalidated after-merge research only when supplied", () => {
  const parse = (raw: object) => parseReport(`\`\`\`crane-report\n${JSON.stringify(raw)}\n\`\`\``);
  const goalPlan = { tasks: [] };
  const afterMergePlan = { steps: [], extra: "Keep the raw research for validation" };
  assert.deepEqual(parse({ goalPlan, afterMergePlan }).afterMergePlan, afterMergePlan);
  assert.deepEqual(parse({ goalPlan, afterMergePlan }).goalPlan, goalPlan);
  assert.equal(parse({ afterMergePlan: null }).afterMergePlan, null);
  assert.equal(Object.hasOwn(parse({ goalPlan }), "afterMergePlan"), false);
});

test("report: malformed or missing JSON preserves the plain-text summary", () => {
  for (const suffix of ["", "```crane-report\n{broken}\n```", "```crane-report\nnull\n```", "```crane-report\n{\"summary\":\"unfinished\"}"]) {
    assert.deepEqual(parseReport(`Work stopped before validation.\n\n${suffix}`), {
      summary: "Work stopped before validation.", findings: [], changedFiles: [],
    });
  }
  assert.deepEqual(parseReport(" \n\n "), {
    summary: "The agent finished without a summary.", findings: [], changedFiles: [],
  });
  assert.equal(parseReport("x".repeat(700)).summary, "x".repeat(600));
});

test("report: partial findings are normalized without losing valid evidence", () => {
  const raw = {
    summary: "  Fixed the regression.  ",
    findings: [null, false, 42, "junk", {}, { title: "Risk", detail: "Needs review", impact: "high", effort: "small" },
      { title: 12, detail: false, impact: "critical", effort: "tiny" }],
    changedFiles: ["src/core/store.ts", 42],
    validation: [{ status: "passed" }],
  };
  assert.deepEqual(parseReport(`Preamble.\n\n\`\`\`crane-report\n${JSON.stringify(raw)}\n\`\`\``), {
    summary: "Fixed the regression.",
    findings: [
      { title: "Untitled finding", detail: "", impact: "medium", effort: "medium" },
      { title: "Risk", detail: "Needs review", impact: "high", effort: "small" },
      { title: "12", detail: "false", impact: "medium", effort: "medium" },
    ],
    changedFiles: ["src/core/store.ts", "42"],
  });
});

test("report: code fences inside a finding's Markdown don't end the report early", () => {
  const raw = {
    summary: "Fixed the flaky test.",
    findings: [{ title: "Reproduce", detail: "Run:\n```sh\nnpm test\n```\nthen compare.", impact: "high", effort: "small" }],
    changedFiles: ["test/a.test.ts"],
  };
  for (const json of [JSON.stringify(raw), JSON.stringify(raw, null, 2)]) {
    assert.deepEqual(parseReport(`Done.\n\n\`\`\`crane-report\n${json}\n\`\`\`\n`), {
      summary: "Fixed the flaky test.",
      findings: [raw.findings[0]],
      changedFiles: ["test/a.test.ts"],
    });
  }
  // The prose fallback still sees the message without the block.
  const empty = JSON.stringify({ summary: "", findings: [{ title: "x", detail: "```\ncode\n```" }] });
  assert.equal(parseReport(`\`\`\`crane-report\n${empty}\n\`\`\`\n\nValidation is incomplete.`).summary, "Validation is incomplete.");
});

test("report: an empty structured summary uses prose outside the fence", () => {
  for (const summary of [undefined, "", "  "]) {
    const report = parseReport(`\`\`\`crane-report\n${JSON.stringify({ summary, findings: {}, changedFiles: "x.ts" })}\n\`\`\`\n\nValidation is incomplete.`);
    assert.deepEqual(report, { summary: "Validation is incomplete.", findings: [], changedFiles: [] });
  }
});

test("report: capture instructions remain agent evidence without accepting a candidate decision", () => {
  const visualReview = { required: true, reason: "Inspection deferred" };
  const captureInstructions = "npm run build -w web\nnpm run screenshot -- /tasks";
  const parse = (instructions: unknown) => parseReport(
    `\`\`\`crane-report\n${JSON.stringify({ visualReview: { ...visualReview, captureInstructions: instructions, status: "waived", commit: "abc" } })}\n\`\`\``
  ).visualReview;
  assert.deepEqual(parse(captureInstructions), { ...visualReview, captureInstructions });
  for (const invalid of [undefined, " ", ["command"], { command: "npm test" }]) {
    assert.deepEqual(parse(invalid), visualReview);
  }
});

test("report: parses the fenced block", () => {
  const text = 'Done.\n\n```crane-report\n{"summary":"All good.","findings":[{"title":"A","detail":"B","impact":"high","effort":"tiny"}],"changedFiles":["x.ts"]}\n```';
  const r = parseReport(text);
  assert.equal(r.summary, "All good.");
  assert.equal(r.findings[0]!.impact, "high");
  assert.equal(r.findings[0]!.effort, "medium"); // unknown values fall back
  assert.deepEqual(r.changedFiles, ["x.ts"]);
});

test("report: falls back to the first paragraph", () => {
  const r = parseReport("The cache key ignores the locale.\n\nMore detail here.");
  assert.equal(r.summary, "The cache key ignores the locale.");
  assert.equal(r.findings.length, 0);
});
