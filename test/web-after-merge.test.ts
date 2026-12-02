import assert from "node:assert/strict";
import { test } from "node:test";
import type { AfterMergeProposal } from "@crane/contracts";
import {
  activeAfterMergeProposal,
  afterMergeRunAction,
  availableAfterMergeEditors,
  canRespondToAfterMergeProposal,
} from "../web/src/lib/after-merge.js";

test("only active after-merge proposals are shown as decisions", () => {
  const proposal: AfterMergeProposal = {
    id: "proposal", repoId: "repo", revision: 1, prompt: "Publish", status: "researching", researchTaskId: "task",
    plan: null, feedback: [], error: null, createdBy: null, createdAt: "", updatedAt: "",
  };
  assert.equal(activeAfterMergeProposal(null), null);
  for (const status of ["researching", "needs_review", "blocked"] as const) {
    const active = { ...proposal, status };
    assert.equal(activeAfterMergeProposal(active), active);
  }
  for (const status of ["saved", "discarded"] as const) {
    assert.equal(activeAfterMergeProposal({ ...proposal, status }), null);
  }
});

test("feedback and discard belong to the operator who started discovery and repo editors", () => {
  const proposal = { createdBy: { kind: "operator", id: "starter", name: "Sam" } } as const;
  assert.equal(canRespondToAfterMergeProposal(proposal, false, "starter"), true);
  assert.equal(canRespondToAfterMergeProposal(proposal, false, "other"), false);
  assert.equal(canRespondToAfterMergeProposal(proposal, false, undefined), false);
  assert.equal(canRespondToAfterMergeProposal(proposal, true, "other"), true);
});

test("only ordinary operators without this repo's grant can be chosen as editors", () => {
  const operators = [
    { id: "admin", role: "admin" }, { id: "granted", role: "operator" }, { id: "candidate", role: "operator" },
  ] as const;
  assert.deepEqual(availableAfterMergeEditors([...operators], [{ operatorId: "granted" }]), [operators[2]]);
});

test("queued runs can be cancelled and terminal runs can be rerun", () => {
  assert.equal(afterMergeRunAction("queued"), "cancel");
  assert.equal(afterMergeRunAction("running"), null);
  for (const status of ["passed", "failed", "interrupted", "superseded", "cancelled"] as const) {
    assert.equal(afterMergeRunAction(status), "rerun");
  }
});
