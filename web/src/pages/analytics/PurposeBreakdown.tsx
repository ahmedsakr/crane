import { RUN_PURPOSE_LABEL, type Analytics } from "@crane/contracts";
import { compact, usd } from "../../lib/format";

export function PurposeBreakdown({ rows }: { rows: Analytics["byPurpose"] }) {
  return (
    <details className="card card-pad spend-details spend-purpose">
      <summary>Spend by purpose</summary>
      <table className="spend-table">
        <thead>
          <tr>
            <th scope="col">Purpose</th>
            <th scope="col">Spent</th>
            <th scope="col">Runs</th>
            <th scope="col">Total tokens</th>
            <th scope="col">Cache read</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.purpose}>
              <th scope="row">{RUN_PURPOSE_LABEL[r.purpose]}</th>
              <td className="tabular">{usd(r.usd)}</td>
              <td className="tabular">{r.runs}</td>
              <td className="tabular">{compact(r.totalTokens)}</td>
              <td className="tabular">{compact(r.cacheReadTokens)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
