import { formatMoney } from "@dustinedwards/site-runtime/money";
import { Link } from "capsomer/react/link";

import { healthScoreClassName } from "~/lib/intelligence/health-band";

/** The row's header cell on the Intelligence customer tables: the name, linked to the customer, over the Stripe id. */
export function CustomerCell({ id, name }: { id: string; name: string | null }) {
  return (
    <th scope="row">
      <Link className="cap-table-open" to={`/intelligence/customers/${id}`}>
        {name ?? "(unnamed)"}
      </Link>
      <span className="fh-line fh-mono fh-tiny fh-quiet">{id}</span>
    </th>
  );
}

export function MrrCell({ cents, currency }: { cents: number; currency: string }) {
  return (
    <td data-label="MRR" data-num="">
      <span className="fh-mono">{cents > 0 ? formatMoney(cents, currency) : "-"}</span>
    </td>
  );
}

/** The score in its band's color, a dash when unscored. */
export function HealthCell({ score }: { score: number | null }) {
  return (
    <td data-label="Health" data-num="">
      {score == null ? (
        <span className="fh-mono fh-quiet">-</span>
      ) : (
        <span className={`fh-mono fh-semibold ${healthScoreClassName(score)}`}>{score}</span>
      )}
    </td>
  );
}
