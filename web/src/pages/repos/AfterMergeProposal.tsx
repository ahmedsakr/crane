import { AFTER_MERGE_PROPOSAL_STATUS_LABEL, type AfterMergeProposal } from "@crane/contracts";
import { useState } from "react";
import { Link } from "react-router-dom";
import { canRespondToAfterMergeProposal, type AfterMergeMutation } from "../../lib/after-merge";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/use-auth";
import { AfterMergeStepFields, AfterMergeSteps, useAfterMergeSteps } from "./AfterMergeSteps";

function PlanNotes({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return <div>
    <h4>{title}</h4>
    <ul>{items.map((item) => <li key={item}>{item}</li>)}</ul>
  </div>;
}

function FeedbackForm({ proposal, busy, change }: {
  proposal: AfterMergeProposal;
  busy: boolean;
  change: AfterMergeMutation;
}) {
  const [feedback, setFeedback] = useState("");
  return <form className="sheet-fields" onSubmit={(e) => {
    e.preventDefault();
    void change(() => api.afterMergeFeedback(proposal.id, proposal.revision, feedback));
  }}>
    <label className="tuning-field">
      <span>What should the research change?</span>
      <textarea className="input" rows={3} value={feedback} maxLength={4000} disabled={busy}
        onChange={(e) => setFeedback(e.target.value)} />
    </label>
    <div><button className="btn btn-quiet btn-sm" disabled={busy || !feedback.trim()}>Send feedback</button></div>
  </form>;
}

function ReviewPlan({ proposal, canChange, busy, change }: ProposalProps) {
  const [editing, setEditing] = useState(false);
  if (!proposal.plan) return null;
  const { summary, steps, requirements, risks } = proposal.plan;
  if (canChange && editing) return <EditPlan {...{ proposal, busy, change }} onCancel={() => setEditing(false)} />;
  return <div className="sheet-fields">
    <p>{summary}</p>
    <AfterMergeSteps steps={steps} />
    <PlanNotes title="Requirements" items={requirements} />
    <PlanNotes title="Risks" items={risks} />
    {canChange && <div className="after-merge-actions">
      <button className="btn btn-primary btn-sm" disabled={busy}
        onClick={() => change(() => api.approveAfterMerge(proposal.id, proposal.revision))}>Save and turn on</button>
      <button className="btn btn-quiet btn-sm" disabled={busy}
        onClick={() => change(() => api.approveAfterMerge(proposal.id, proposal.revision, { enable: false }))}>
        Save with steps off
      </button>
      <button className="btn btn-quiet btn-sm" disabled={busy} onClick={() => setEditing(true)}>Edit proposed steps</button>
    </div>}
  </div>;
}

function EditPlan({ proposal, busy, change, onCancel }: Omit<ProposalProps, "canChange"> & { onCancel: () => void }) {
  const draft = useAfterMergeSteps(proposal.plan!.steps);
  return <form className="sheet-fields" onSubmit={(e) => {
    e.preventDefault();
    void change(() => api.editAfterMergePlan(proposal.id, proposal.revision, draft.read()), onCancel);
  }}>
    <AfterMergeStepFields draft={draft} busy={busy} />
    <div className="after-merge-actions">
      <button className="btn btn-primary btn-sm" disabled={busy}>Save proposed steps</button>
      <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}

interface ProposalProps {
  proposal: AfterMergeProposal;
  canChange: boolean;
  busy: boolean;
  change: AfterMergeMutation;
}

export function AfterMergeProposalPanel({ proposal, canChange, busy, change }: ProposalProps) {
  const { operator } = useAuth();
  const canRespond = canRespondToAfterMergeProposal(proposal, canChange, operator?.id);
  return <section className="after-merge-section" aria-label="Discovery proposal">
    <div className="after-merge-actions">
      <h3 className="card-title" role="status">{AFTER_MERGE_PROPOSAL_STATUS_LABEL[proposal.status]}</h3>
      <Link to={`/tasks/${encodeURIComponent(proposal.researchTaskId)}`}>View research task</Link>
    </div>
    <p className="muted">{proposal.prompt}</p>
    {proposal.error && <p className="error-text" role="alert">{proposal.error}</p>}
    {proposal.status === "needs_review" && <ReviewPlan {...{ proposal, canChange, busy, change }} />}
    {proposal.feedback.length > 0 && <details>
      <summary>Previous feedback</summary>
      <ul>{proposal.feedback.map((entry, index) => <li key={index}>{entry.text}</li>)}</ul>
    </details>}
    {canRespond && proposal.status !== "researching" && <FeedbackForm {...{ proposal, busy, change }} />}
    {canRespond && <div>
      <button className="btn btn-ghost btn-sm" disabled={busy}
        onClick={() => change(() => api.discardAfterMergeProposal(proposal.id))}>Discard</button>
    </div>}
  </section>;
}
