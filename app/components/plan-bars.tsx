import { formatMoneyShort } from "@dustinedwards/site-runtime/money";

import type { PlanRow } from "~/lib/intelligence/dashboard";
import "capsomer/meter.css";
import "./plan-bars.css";

/** MRR by plan, largest first: each plan's name, a bar against the largest plan, and its MRR. A list
 *  of native meters, not an Enarratio chart: a plan's name is as long as the merchant made it, and a
 *  chart's label column wraps it on a phone, where a row here puts the name above its bar. Native, so
 *  the bars are drawn without script and the product page (which does not hydrate) shows the same list. */
export function PlanBars({
  rows,
  currency,
  source,
}: {
  rows: readonly PlanRow[];
  currency: string;
  source: string;
}) {
  const largest = rows[0]?.mrrCents ?? 0;
  return (
    <div className="fh-plan-bars">
      <ul role="list">
        {rows.map((r) => {
          const mrr = formatMoneyShort(r.mrrCents, currency);
          return (
            <li key={r.plan}>
              <span className="fh-plan-bars-name">{r.plan}</span>
              <meter
                className="cap-meter"
                max={largest}
                value={r.mrrCents}
                aria-label={`${r.plan}: ${mrr} of MRR`}
              />
              <span className="fh-mono cap-num fh-text">{mrr}</span>
            </li>
          );
        })}
      </ul>
      <p className="fh-small fh-quiet">Source: {source}</p>
    </div>
  );
}
