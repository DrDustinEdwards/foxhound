import { Table } from "capsomer/react/table";
import { Pill } from "capsomer/react/status";
import "capsomer/status.css";
import { formatDate } from "capsomer/behavior/time";
import { BADGE_PILL, type BadgeTone } from "~/lib/recovery/labels";
import { accountScope } from "~/lib/auth/context";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { listWinbackSequences } from "~/lib/recovery/step-queries.server";
import { WINBACK_STATUS } from "~/lib/recovery/winback";

import { ConsolePage } from "~/components/console-page";
import type { Route } from "./+types/winback";
import { noindexMeta } from "~/lib/seo/noindex";
import "capsomer/table.css";

export const meta = noindexMeta("Win-back - Foxhound");

export async function loader({ context }: Route.LoaderArgs) {
  const { db, accountId } = accountScope(context);
  const sequences = await listWinbackSequences(db, accountId);
  return { sequences };
}

const STATUS_LABEL: Record<string, string> = {
  // The customer has canceled; what is active is the win-back sequence.
  [WINBACK_STATUS.ACTIVE]: "Sequence active",
  [WINBACK_STATUS.REACTIVATED]: "Reactivated",
  [WINBACK_STATUS.EXHAUSTED]: "Exhausted",
  [WINBACK_STATUS.RESOLVED]: "Resolved",
};

// Purple is reserved for win-back attribution (DESIGN.md): a reactivated
// sequence is the one place outside Stripe Connect UI that color appears.
function statusTone(status: string): BadgeTone {
  return status === WINBACK_STATUS.REACTIVATED ? "purple" : "neutral";
}

export default function Winback({ loaderData }: Route.ComponentProps) {
  const { sequences } = loaderData;

  return (
    <ConsolePage title="Win-back">
      {sequences.length === 0 ? (
        <p className="fh-empty-box fh-body fh-quiet">No cancellations yet.</p>
      ) : (
        <Table caption="Win-back customers" captionHidden reflow className="fh-list-table">
          <thead>
            <tr>
              <th scope="col">Customer</th>
              <th scope="col">Plan</th>
              <th scope="col">Canceled</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {sequences.map((seq) => (
              <tr key={seq.id}>
                <td>
                  <p className="fh-text">{seq.customerName ?? seq.customerEmail}</p>
                  <p className="fh-tiny fh-quiet">{seq.customerEmail}</p>
                </td>
                <td data-label="Plan" className="fh-quiet">
                  <span className="fh-winback-plan">
                    {seq.planName ?? "-"}
                    {seq.amountCents != null && seq.currency ? (
                      <span className="cap-keep fh-mono fh-text">
                        {formatMoney(seq.amountCents, seq.currency)}
                      </span>
                    ) : null}
                  </span>
                </td>
                <td data-label="Canceled" className="fh-quiet">
                  {formatDate(seq.createdAt, { style: "medium" }) ?? ""}
                </td>
                <td data-label="Status">
                  <div className="fh-winback-cell">
                    <Pill {...BADGE_PILL[statusTone(seq.status)]}>
                      {STATUS_LABEL[seq.status] ?? seq.status}
                    </Pill>
                    {seq.status === WINBACK_STATUS.REACTIVATED && seq.reactivatedAt ? (
                      <span className="fh-tiny fh-quiet">
                        Won back {formatDate(seq.reactivatedAt, { style: "medium" }) ?? ""}
                      </span>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </ConsolePage>
  );
}
