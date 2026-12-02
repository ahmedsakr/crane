import type { AfterMergeEditor, AfterMergeProposal, AfterMergeRun, OperatorProfile } from "@crane/contracts";

export type AfterMergeMutation = (request: () => Promise<unknown>, onSuccess?: () => void) => Promise<void>;

export function activeAfterMergeProposal(proposal: AfterMergeProposal | null) {
  if (proposal?.status === "saved" || proposal?.status === "discarded") return null;
  return proposal;
}

export function canRespondToAfterMergeProposal(
  proposal: Pick<AfterMergeProposal, "createdBy">,
  canChange: boolean,
  operatorId: string | undefined,
) {
  return canChange || (proposal.createdBy?.kind === "operator" && proposal.createdBy.id === operatorId);
}

export function availableAfterMergeEditors<T extends Pick<OperatorProfile, "id" | "role">>(
  operators: T[],
  editors: Pick<AfterMergeEditor, "operatorId">[],
) {
  const granted = new Set(editors.map((editor) => editor.operatorId));
  return operators.filter((operator) => operator.role === "operator" && !granted.has(operator.id));
}

export function afterMergeRunAction(status: AfterMergeRun["status"]): "cancel" | "rerun" | null {
  if (status === "queued") return "cancel";
  if (status === "running") return null;
  return "rerun";
}
