import { acceptanceCheckRun, acceptanceFor, type AcceptanceResult, type Task } from "@crane/contracts";
import { AcceptanceChecks } from "../../components/AcceptanceChecks";
import { Section } from "../../components/Section";

function AcceptanceChip({ reported, said, index }: { reported: boolean; said: AcceptanceResult | undefined; index: number }) {
  if (!reported) return <span className="chip">{index + 1}</span>;
  if (said?.met) return <span className="chip chip-ok">Met</span>;
  return <span className="chip chip-bad">{said ? "Not met" : "Not reported"}</span>;
}

interface AcceptanceItemsProps {
  task: Task;
  acceptance: string[];
  acceptanceChecks: string[];
}

function AcceptanceItems({ task, acceptance, acceptanceChecks }: AcceptanceItemsProps) {
  const { report } = task;
  return <>
    {acceptance.map((criterion, i) => {
      const said = acceptanceFor(report, criterion);
      return (
        <div className="acceptance-item" key={i}>
          <AcceptanceChip reported={!!report} said={said} index={i} />
          <p>{criterion}</p>
          {said?.evidence && <p className="evidence">{said.evidence}</p>}
        </div>
      );
    })}
    <AcceptanceChecks task={task} commands={acceptanceChecks} />
  </>;
}

export function UnmetAcceptance({ task }: { task: Task }) {
  const acceptance = (task.acceptance ?? []).filter(criterion => acceptanceFor(task.report, criterion)?.met !== true);
  const acceptanceChecks = (task.acceptanceChecks ?? []).filter(command => acceptanceCheckRun(task, command)?.status !== "passed");
  return <div className="decision-acceptance">
    <AcceptanceItems task={task} acceptance={acceptance} acceptanceChecks={acceptanceChecks} />
  </div>;
}

export function AcceptanceSection({ task, acceptance, acceptanceChecks, unmet }: AcceptanceItemsProps & { unmet: number }) {
  const required = acceptance.length + acceptanceChecks.length;
  if (required === 0) return null;
  return (
    <Section id="acceptance" title={<>
      Acceptance criteria{" "}
      <span className="count">{task.report ? `${required - unmet} of ${required} met` : required}</span>
    </>}>
      <div className="card card-pad" style={{ paddingBlock: 0 }}>
        <AcceptanceItems task={task} acceptance={acceptance} acceptanceChecks={acceptanceChecks} />
      </div>
    </Section>
  );
}
