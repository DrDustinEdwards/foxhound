import { formatDate } from "capsomer/behavior/time";
import { accountScope } from "~/lib/auth/context";
import { getReportsArchive } from "~/lib/intelligence/views.server";

import { ConsolePage } from "~/components/console-page";
import type { Route } from "./+types/reports";
import { noindexMeta } from "~/lib/seo/noindex";

export const meta = noindexMeta("Intelligence reports - Foxhound");

export async function loader({ context }: Route.LoaderArgs) {
  const { db, accountId } = accountScope(context);

  return { reports: await getReportsArchive(db, accountId) };
}

export default function IntelligenceReportsPage({ loaderData }: Route.ComponentProps) {
  const { reports } = loaderData;

  return (
    <ConsolePage title="Reports" width="narrow">
      {reports.length === 0 ? (
        <p className="fh-empty-box fh-body fh-quiet">No reports yet.</p>
      ) : (
        <ol className="cap-stack" data-gap="5">
          {reports.map((r) => (
            <li key={r.id} className="fh-box">
              <p className="fh-mono fh-tiny fh-quiet fh-caps">
                {formatDate(r.reportMonth, { style: "monthYear" })}
              </p>
              <p className="fh-mt-3 fh-body fh-text">{r.narrative}</p>
              <p className="fh-mt-3 fh-tiny fh-quiet">
                Generated {formatDate(r.generatedAt, { style: "medium" }) ?? ""}
              </p>
            </li>
          ))}
        </ol>
      )}
    </ConsolePage>
  );
}
