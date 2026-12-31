import { dayKey } from "@dustinedwards/site-runtime/time";
import { accountScope } from "~/lib/auth/context";
import { csvResponse } from "@dustinedwards/site-runtime/csv";
import { buildPaymentsCsv } from "~/lib/recovery/payments-csv";
import { listFilteredFailedPayments, readPaymentFilters } from "~/lib/recovery/queries.server";
import { countStepsForFailedPayments } from "~/lib/recovery/step-queries.server";

import type { Route } from "./+types/export";

// Re-runs the list's own filters, sort and page, server side and scoped to the account. A page size of "All" exports what the list shows, up to its cap.

export async function loader({ context, request }: Route.LoaderArgs) {
  const { db, accountId } = accountScope(context);
  const nowMs = Date.now();

  const { filters } = await readPaymentFilters(
    db,
    accountId,
    new URL(request.url).searchParams,
    nowMs,
  );
  const result = await listFilteredFailedPayments(db, accountId, filters);

  const stepCounts = await countStepsForFailedPayments(
    db,
    accountId,
    result.payments.map((p) => p.id),
  );
  const csv = buildPaymentsCsv(result.payments, stepCounts);
  const filename = `foxhound-payments-${dayKey(nowMs, "UTC")}.csv`;
  return csvResponse(csv, filename);
}
