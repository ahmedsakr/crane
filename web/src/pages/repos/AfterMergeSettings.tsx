import type { AfterMergeConfig } from "@crane/contracts";
import { useId, useState } from "react";
import { AgentFields, agentRunOptions, NO_AGENT_CHOICE } from "../../components/AgentFields";
import { SheetBody, SheetFoot } from "../../components/Sheet";
import type { AfterMergeMutation } from "../../lib/after-merge";
import { api } from "../../lib/api";
import { useDrivers } from "../../lib/hooks";
import { AfterMergeStepFields, AfterMergeSteps, useAfterMergeSteps } from "./AfterMergeSteps";

interface SavedProps {
  config: AfterMergeConfig;
  busy: boolean;
  change: AfterMergeMutation;
}

export function SavedAfterMerge({ config, busy, change, canChange, onEdit }: SavedProps & {
  canChange: boolean;
  onEdit: () => void;
}) {
  const state = config.enabled ? "On" : "Off";
  return <section className="after-merge-section" aria-label="Saved steps">
    <div className="after-merge-actions">
      <h3 className="card-title">Saved steps</h3>
      {canChange ? <label className="after-merge-switch">
        <input type="checkbox" role="switch" aria-label="Run steps after merge" checked={config.enabled} disabled={busy}
          onChange={(e) => {
            const { checked } = e.target;
            void change(() => api.setAfterMergeEnabled(config.repoId, checked));
          }} />
        {state}
      </label> : <span className="chip">{state}</span>}
    </div>
    <AfterMergeSteps steps={config.steps} />
    {canChange && <div><button className="btn btn-quiet btn-sm" disabled={busy} onClick={onEdit}>Edit saved steps</button></div>}
  </section>;
}

export function AfterMergeDiscovery({ config, busy, change, onBack, pinned }: SavedProps & {
  onBack: () => void;
  pinned?: boolean;
}) {
  const [prompt, setPrompt] = useState(config.prompt ?? "");
  const [agent, setAgent] = useState(NO_AGENT_CHOICE);
  const { drivers } = useDrivers();
  const formId = useId();
  const button = <button className="btn btn-primary btn-sm" form={formId} disabled={busy || !prompt.trim()}>Discover</button>;
  const form = <form id={formId} className="sheet-fields" onSubmit={(e) => {
    e.preventDefault();
    if (prompt.trim()) void change(() => api.discoverAfterMerge(config.repoId, prompt, agentRunOptions(agent, drivers ?? [])), onBack);
  }}>
    <label className="tuning-field">
      <span>Describe what should happen after each merge</span>
      <textarea className="input" rows={4} value={prompt} maxLength={4000} disabled={busy}
        placeholder="Build the site and deploy it using the AWS CLI"
        onChange={(e) => setPrompt(e.target.value)} />
    </label>
    <details>
      <summary>Research agent</summary>
      <div className="sheet-fields goal-options">
        <AgentFields value={agent} onChange={setAgent} drivers={drivers ?? []} disabled={busy} />
      </div>
    </details>
    {!pinned && <div>{button}</div>}
  </form>;
  if (!pinned) return form;
  return <>
    <SheetBody>{form}</SheetBody>
    <SheetFoot>{button}</SheetFoot>
  </>;
}

export function EditAfterMergeSteps({ config, busy, change, onBack }: SavedProps & { onBack: () => void }) {
  const draft = useAfterMergeSteps(config.steps.length ? config.steps : [{ command: "", purpose: "" }]);
  const formId = useId();
  return <>
    <SheetBody>
      <form id={formId} className="sheet-fields" onSubmit={(e) => {
        e.preventDefault();
        void change(() => api.setAfterMergeSteps(config.repoId, draft.read()), onBack);
      }}>
        <AfterMergeStepFields draft={draft} busy={busy} />
      </form>
      {config.steps.length > 0 && <details className="access-details">
        <summary>Clear saved steps</summary>
        <p>Clearing removes all saved steps and turns them off.</p>
        <button className="btn btn-quiet btn-sm" disabled={busy}
          onClick={() => change(() => api.clearAfterMergeSteps(config.repoId), onBack)}>Clear steps</button>
      </details>}
    </SheetBody>
    <SheetFoot>
      <button className="btn btn-primary btn-sm" form={formId} disabled={busy}>Save steps</button>
    </SheetFoot>
  </>;
}
