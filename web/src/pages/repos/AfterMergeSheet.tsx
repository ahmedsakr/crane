import { AFTER_MERGE_RUN_STATUS_LABEL, type AfterMergeView, type Repo } from "@crane/contracts";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Sheet, SheetBody, SheetHead } from "../../components/Sheet";
import { activeAfterMergeProposal, type AfterMergeMutation } from "../../lib/after-merge";
import { api } from "../../lib/api";
import { useApp } from "../../lib/app-context";
import { usePoll } from "../../lib/hooks";
import { useSubmit } from "../../lib/use-submit";
import { AfterMergeEditors } from "./AfterMergeEditors";
import { AfterMergeProposalPanel } from "./AfterMergeProposal";
import { AfterMergeDiscovery, EditAfterMergeSteps, SavedAfterMerge } from "./AfterMergeSettings";

const PERMISSION_NOTE = "Only admins and this repo's after-merge editors can change these";
type Mode = "main" | "discover" | "edit";

function RecentRuns({ repoId }: { repoId: string }) {
  const { data, error } = usePoll(() => api.repoAfterMergeRuns(repoId), 5000, [repoId]);
  if (error) return <p className="error-text" role="alert">{error}</p>;
  if (!data) return <p role="status">Loading…</p>;
  if (!data.length) return <p className="muted">No runs yet.</p>;
  return <ul>
    {data.map((run) => <li key={run.id}>
      <Link to={`/tasks/${encodeURIComponent(run.taskId)}`} state={{ afterMergeRunId: run.id }}>
        {AFTER_MERGE_RUN_STATUS_LABEL[run.status]} · {run.id}
      </Link>
    </li>)}
  </ul>;
}

function AfterMergeRunList({ repoId }: { repoId: string }) {
  const [open, setOpen] = useState(false);
  return <details className="access-details" onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary>Recent runs</summary>
    {open && <RecentRuns repoId={repoId} />}
  </details>;
}

function AfterMergeHome({ view, busy, change, onOpen }: {
  view: AfterMergeView;
  busy: boolean;
  change: AfterMergeMutation;
  onOpen: (mode: Mode) => void;
}) {
  const { config, canChange } = view;
  const proposal = activeAfterMergeProposal(view.proposal);
  const hasSteps = config.steps.length > 0;
  return <SheetBody>
    <div className="sheet-fields after-merge-home">
      {!canChange && <p className="muted">{PERMISSION_NOTE}</p>}
      {proposal && <AfterMergeProposalPanel key={`${proposal.id}:${proposal.revision}`} {...{ proposal, canChange, busy, change }} />}
      {hasSteps && <SavedAfterMerge {...{ config, canChange, busy, change }} onEdit={() => onOpen("edit")} />}
      {!hasSteps && !proposal && <AfterMergeDiscovery {...{ config, busy, change }} onBack={() => onOpen("main")} />}
      <div className="after-merge-actions">
        {(hasSteps || proposal) && <button className="btn btn-quiet btn-sm" disabled={busy}
          onClick={() => onOpen("discover")}>Discover again</button>}
        {canChange && !hasSteps && <button className="btn btn-ghost btn-sm" disabled={busy}
          onClick={() => onOpen("edit")}>Enter steps manually</button>}
      </div>
      <AfterMergeEditors {...{ view, busy, change }} />
      <AfterMergeRunList repoId={config.repoId} />
    </div>
  </SheetBody>;
}

const TITLES: Record<Mode, string> = { main: "After merge", discover: "Discover after-merge steps", edit: "Edit after-merge steps" };

export function AfterMergeSheet({ repo, onClose }: { repo: Pick<Repo, "id" | "name">; onClose: () => void }) {
  const { refresh: refreshApp } = useApp();
  const { data: view, error: loadError, refresh } = usePoll(() => api.repoAfterMerge(repo.id), 2500, [repo.id]);
  const { busy, error, submit } = useSubmit();
  const [selected, setMode] = useState<Mode>("main");
  const mode = selected === "edit" && !view?.canChange ? "main" : selected;
  const back = () => setMode("main");
  const change: AfterMergeMutation = (request, onSuccess) => submit(async () => {
    await request();
    await refresh();
    refreshApp();
    onSuccess?.();
  });

  return <Sheet onClose={onClose} onDismiss={mode === "main" ? onClose : back} view={mode}>
    <SheetHead title={`${TITLES[mode]} for ${repo.name}`}
      subtitle={mode === "main" ? "Choose what Crane runs after each successful merge." : undefined}
      onBack={mode === "main" ? undefined : back} />
    {(error || loadError) && <p className="error-text after-merge-error" role="alert">{error || loadError}</p>}
    {!view && !loadError && <SheetBody><p role="status">Loading…</p></SheetBody>}
    {view && mode === "main" && <AfterMergeHome {...{ view, busy, change }} onOpen={setMode} />}
    {view && mode === "discover" && <AfterMergeDiscovery config={view.config} {...{ busy, change }} onBack={back} pinned />}
    {view && mode === "edit" && <EditAfterMergeSteps config={view.config} {...{ busy, change }} onBack={back} />}
  </Sheet>;
}
