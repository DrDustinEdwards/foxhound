import { Table } from "capsomer/react/table";
import { Empty } from "capsomer/react/empty";
import { routerRenderLink } from "capsomer/react/link";
import { Pagination, pageCountOf, pageHref, parsePage } from "capsomer/react/pagination";
import { Panel } from "capsomer/react/panel";
import { Pill } from "capsomer/react/status";
import "capsomer/empty.css";
import "capsomer/pagination.css";
import "capsomer/panel.css";
import "capsomer/status.css";
import "capsomer/table.css";
// Capsomer's tokens, imported so the page is whole under any layout.
import "~/site-header.css";

import { accountScope } from "~/lib/auth/context";
import { CustomerCell, HealthCell, MrrCell } from "~/components/intelligence-cells";
import type { RecommendedAction } from "~/lib/intelligence/recommend";
import {
  listActionableRecommendations,
  RECOMMENDATIONS_PAGE_SIZE,
  type RecommendationRow,
} from "~/lib/intelligence/recommendations.server";

import { ConsolePage } from "~/components/console-page";
import type { Route } from "./+types/recommendations";
import { noindexMeta } from "~/lib/seo/noindex";

// /intelligence/recommendations. Rows are paged highest MRR first and grouped into sections within the page. The action comes from the nightly scoring batch (app/lib/intelligence/recommend.ts); a section over data nothing writes is not built. No Foxhound class sits on a Capsomer element.

export const meta = noindexMeta("Recommendations - Foxhound");

interface Section {
  title: string;
  actions: RecommendedAction[];
}

// Less the actions nothing produces.
const SECTIONS: Section[] = [
  {
    title: "Reach Out Personally",
    actions: ["personal_outreach"],
  },
  {
    title: "Watch Closely",
    actions: ["continue_automated_priority"],
  },
];

const ACTION_LABEL: Partial<Record<RecommendedAction, string>> = {
  personal_outreach: "Personal outreach",
  continue_automated_priority: "Watch closely",
};

export async function loader({ context, request }: Route.LoaderArgs) {
  const { db, accountId } = accountScope(context);

  const page = parsePage(new URL(request.url).searchParams.get("page"));
  const { rows, totalCount } = await listActionableRecommendations(db, accountId, page);
  const totalPages = pageCountOf(totalCount, RECOMMENDATIONS_PAGE_SIZE);

  return { rows, totalCount, page, totalPages };
}

const recommendationsHref = (page: number) => pageHref("/intelligence/recommendations", {}, page);

export default function IntelligenceRecommendationsPage({ loaderData }: Route.ComponentProps) {
  const { rows, totalCount, page, totalPages } = loaderData;

  return (
    <ConsolePage title="Recommendations">
      {totalCount === 0 ? (
        <Panel>
          <Empty kind="all-clear" titleAs="h2" title="No action needed right now." flush />
        </Panel>
      ) : (
        <div className="cap-stack" data-gap="6">
          {SECTIONS.map((section) => {
            const sectionRows = rows.filter((r) => section.actions.includes(r.recommendedAction));
            if (sectionRows.length === 0) return null;
            return <SectionTable key={section.title} section={section} rows={sectionRows} />;
          })}
        </div>
      )}

      {totalPages > 1 ? (
        <div className="fh-mt-5">
          <Pagination
            form="steps"
            page={page}
            pageCount={totalPages}
            hrefFor={recommendationsHref}
            renderLink={routerRenderLink}
            label="Recommendation pages"
          />
        </div>
      ) : null}
    </ConsolePage>
  );
}

function SectionTable({ section, rows }: { section: Section; rows: RecommendationRow[] }) {
  return (
    <Panel title={section.title} flush>
      <Table caption={section.title} captionHidden reflow="medium">
        <thead>
          <tr>
            <th scope="col">Customer</th>
            <th scope="col">Plan</th>
            <th scope="col" data-num="">
              MRR
            </th>
            <th scope="col" data-num="">
              Health
            </th>
            <th scope="col">Recommendation</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.stripeCustomerId}>
              <CustomerCell id={c.stripeCustomerId} name={c.customerName} />
              <td data-label="Plan">
                <Pill variant="outline">{c.planName ?? "-"}</Pill>
              </td>
              <MrrCell cents={c.mrrContributionCents} currency={c.currency} />
              <HealthCell score={c.healthScore} />
              <td data-label="Recommendation">
                <span className="fh-tiny fh-quiet">
                  {ACTION_LABEL[c.recommendedAction] ?? c.recommendedAction}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}
