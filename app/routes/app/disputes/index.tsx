import type { DisputeState } from "~/lib/constants";
import { Table } from "capsomer/react/table";
import { Panel } from "capsomer/react/panel";
import { data } from "react-router";
import { Link, routerRenderLink } from "capsomer/react/link";
import { Empty } from "capsomer/react/empty";
import { Pagination, pageEnvelope, pageHref, parsePage } from "capsomer/react/pagination";
import { Pill, type Tone as PillTone } from "capsomer/react/status";
import "capsomer/empty.css";
import "capsomer/pagination.css";
import "capsomer/panel.css";
import "capsomer/status.css";
import "capsomer/table.css";
// Capsomer's tokens, imported so the page is whole under any layout.
import "~/site-header.css";

import { EarlyFraudWarnings } from "~/components/early-fraud-warnings";
import { SyncDisputeLink } from "~/components/sync-dispute-link";
import { StaticStatTile, StatTiles } from "capsomer/react/stat-tile";
import "capsomer/stat-tile.css";
import { formatAmounts, groupSumByCurrency } from "~/lib/money/totals";
import { accountMoneyCurrency } from "~/lib/intelligence/directory.server";
import { isOwner } from "~/lib/auth";
import { accountPost, accountScope } from "~/lib/auth/context";
import {
  ANSWERED_IN_STRIPE_LABEL,
  daysUntilDeadline,
  deadlineClassName,
  deadlineShort,
  deadlineUrgency,
  disputeDetailsNotKept,
  disputeListStatus,
  humanizeDisputeReason,
  isDisputeResolved,
} from "~/lib/disputes/labels";
import { canApproveDispute, waitsOnBank } from "~/lib/disputes/approval";
import { getDisputeFeesOwed } from "~/lib/disputes/fees-owed.server";
import {
  isWarningIntent,
  listEarlyFraudWarnings,
  runWarningAction,
} from "~/lib/disputes/fraud-warnings.server";
import { syncDisputeAnswer } from "~/lib/disputes/manual-import.server";
import {
  disputeStatGroups,
  getCustomerHealthScores,
  getDisputesWithEvidence,
  listDisputesPage,
} from "~/lib/disputes/queries.server";
import { computeDisputeStatsFromGroups, winRateCard } from "~/lib/disputes/stats";
import { healthScoreClassName } from "~/lib/intelligence/health-band";
import type { Tone } from "~/lib/recovery/labels";
import { formatMoney } from "@dustinedwards/site-runtime/money";

import { ConsolePage } from "~/components/console-page";
import type { Route } from "./+types/index";
import { noindexMeta } from "~/lib/seo/noindex";

// The loader is read-only, billing records included.

export const meta = noindexMeta("Disputes - Foxhound");

const DISPUTES_PAGE_SIZE = 25;

export async function loader({ context, request }: Route.LoaderArgs) {
  const { auth, db, accountId } = accountScope(context);

  // The cards count every dispute in SQL; the table reads one page.
  const nowMs = Date.now();
  const [groups, feesOwed, warnings, currency] = await Promise.all([
    disputeStatGroups(db, accountId),
    getDisputeFeesOwed(db, accountId, nowMs),
    listEarlyFraudWarnings(db, accountId),
    accountMoneyCurrency(db, accountId),
  ]);
  const { page, pageCount, total } = pageEnvelope(
    parsePage(new URL(request.url).searchParams.get("page")),
    DISPUTES_PAGE_SIZE,
    groups.reduce((n, g) => n + g.count, 0),
  );
  const { rows: disputes } = await listDisputesPage(db, accountId, page, DISPUTES_PAGE_SIZE);

  const parts = computeDisputeStatsFromGroups(groups);
  const stats = {
    openCount: parts.openCount,
    atStake: groupSumByCurrency(parts.atStakeParts),
    submittedByFoxhoundCount: parts.submittedByFoxhoundCount,
    feesOwed: groupSumByCurrency(feesOwed),
    wonCount: parts.wonCount,
    lostCount: parts.lostCount,
    winRatePct: parts.winRatePct,
    // An empty figure reads as zero in the account's currency.
    currency,
  };

  // The customer's Intelligence health score (free).
  const health = await getCustomerHealthScores(
    db,
    accountId,
    disputes.map((d) => d.stripeCustomerId).filter((id): id is string => id !== null),
  );

  // "Evidence ready" only when the draft holds evidence.
  const withEvidence = [
    ...(await getDisputesWithEvidence(
      db,
      accountId,
      disputes
        .filter((d) => d.state === "pending_review" || d.state === "approved")
        .map((d) => d.id),
    )),
  ];

  // Withheld from the demo; the middleware's method gate is still the boundary for a hand-crafted POST.
  return {
    disputes,
    pagination: { page, pageCount, total, perPage: DISPUTES_PAGE_SIZE },
    stats,
    health,
    withEvidence,
    nowMs,
    isDemo: auth.isDemo,
    isOwner: isOwner(auth.membership),
    warnings: warnings.any ? warnings.open : null,
  };
}

// A route action, not /api/*, so the app shell's demo method gate and account resolution cover it.
export async function action({ request, context }: Route.ActionArgs) {
  if (request.method !== "POST") {
    return Response.json({ error: "method_not_allowed" }, { status: 405 });
  }
  const { env, auth, accountId, form, intent } = await accountPost(context, request);
  if (isWarningIntent(intent)) {
    // A refund cannot be undone, so only the account owner makes one.
    if (intent !== "dismiss_warning" && !isOwner(auth.membership)) {
      return data(
        { efw: { ok: false, message: "Only the account owner can do this." } },
        { status: 403 },
      );
    }
    const result = await runWarningAction(
      env,
      accountId,
      intent,
      String(form.get("warning_id") ?? ""),
    );
    return data(result.data, { status: result.status });
  }
  return syncDisputeAnswer(env, accountId, form.get("stripe_dispute_id"));
}

/** Capsomer has no in-progress tone and the accent is amber. */
const PILL_TONE: Record<Tone, PillTone | undefined> = {
  success: "ok",
  failure: "crit",
  neutral: undefined,
};

function WinRateTile({ stats }: { stats: Parameters<typeof winRateCard>[0] }) {
  const { value, subtext } = winRateCard(stats);
  return <StaticStatTile size="lg" label="Win rate" figure={value} detail={subtext} />;
}

export default function Disputes({ loaderData, actionData }: Route.ComponentProps) {
  const { disputes, pagination, stats, health, withEvidence, nowMs, isDemo, isOwner, warnings } =
    loaderData;
  const hasEvidence = new Set(withEvidence);

  return (
    <ConsolePage title="Dashboard">
      <div className="fh-disputes-tiles">
        <StatTiles layout="grid" label="Dispute figures">
          <StaticStatTile size="lg" label="Open disputes" figure={String(stats.openCount)} />
          <StaticStatTile
            size="lg"
            label="At stake"
            figure={formatAmounts(stats.atStake, { currency: stats.currency })}
          />
          <StaticStatTile
            size="lg"
            label="Submitted by Foxhound"
            figure={String(stats.submittedByFoxhoundCount)}
          />
          <StaticStatTile
            size="lg"
            label="Fees owed"
            figure={formatAmounts(stats.feesOwed, { currency: stats.currency })}
          />
          <WinRateTile stats={stats} />
        </StatTiles>
      </div>

      {pagination.total === 0 ? (
        <Empty kind="nothing-yet" title="No disputes yet." />
      ) : (
        <Panel flush>
          <Table caption="Disputes" captionHidden reflow="medium">
            <thead>
              <tr>
                <th scope="col">Customer</th>
                <th scope="col" data-num="">
                  Amount
                </th>
                <th scope="col">Reason</th>
                <th scope="col">Foxhound status</th>
                <th scope="col">Deadline</th>
                <th scope="col">
                  <span className="cap-sr-only">View</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {disputes.map((d) => {
                const resolved = isDisputeResolved(d.state);
                const answered = waitsOnBank(d);
                const days =
                  answered || !canApproveDispute(d.state as DisputeState)
                    ? null
                    : daysUntilDeadline(d.evidenceDeadline, nowMs);
                const status = answered
                  ? { label: ANSWERED_IN_STRIPE_LABEL, tone: "neutral" as const }
                  : disputeListStatus({
                      state: d.state,
                      submittedBy: d.submittedBy,
                      hasEvidence: hasEvidence.has(d.id),
                      stripeStatus: d.status,
                    });
                const notKept = disputeDetailsNotKept(d, nowMs);
                const name = d.customerName || (notKept ? "Details not kept" : "Unknown");
                const score = d.stripeCustomerId ? health[d.stripeCustomerId] : undefined;
                return (
                  <tr key={d.id} data-dispute={d.id}>
                    <td>
                      <div className="fh-small fh-text">
                        {name}
                        {score === undefined ? null : (
                          <span
                            className={`fh-disputes-score fh-mono fh-tiny ${healthScoreClassName(score)}`}
                          >
                            <span className="cap-sr-only">Intelligence health score </span>
                            {score}
                          </span>
                        )}
                      </div>
                      <div className="fh-tiny fh-quiet">{d.customerEmail || ""}</div>
                    </td>
                    <td data-label="Amount" data-num="">
                      {formatMoney(d.amountCents, d.currency)}
                    </td>
                    <td data-label="Reason" className="fh-small fh-soft">
                      {humanizeDisputeReason(d.reason)}
                    </td>
                    <td data-label="Foxhound status">
                      <Pill tone={PILL_TONE[status.tone]}>{status.label}</Pill>
                    </td>
                    <td
                      data-label="Deadline"
                      className={`fh-mono fh-small ${resolved ? "" : deadlineClassName(deadlineUrgency(days))}`}
                    >
                      {deadlineShort(days, resolved)}
                    </td>
                    <td>
                      <Link to={`/disputes/${d.id}`} className="fh-disputes-link fh-small fh-brand">
                        View
                        <span className="cap-sr-only">
                          {notKept ? " the dispute" : ` the dispute from ${name}`}
                        </span>
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Panel>
      )}

      {pagination.pageCount > 1 ? (
        <div className="fh-mt-5">
          <Pagination
            page={pagination.page}
            pageCount={pagination.pageCount}
            total={pagination.total}
            perPage={pagination.perPage}
            noun="disputes"
            hrefFor={(n) => pageHref("/disputes/dashboard", {}, n)}
            renderLink={routerRenderLink}
            label="Dispute pages"
          />
        </div>
      ) : null}

      {/* Outside the empty state: an account with no disputes may be importing one that predates the connection. */}

      {warnings ? (
        <EarlyFraudWarnings
          warnings={warnings}
          result={actionData && "efw" in actionData ? actionData.efw : undefined}
          confirmId={actionData && "efwConfirm" in actionData ? actionData.efwConfirm : null}
          readOnly={isDemo}
          canRefund={isOwner}
        />
      ) : null}

      {isDemo ? null : (
        <SyncDisputeLink
          result={actionData && "sync" in actionData ? actionData.sync : undefined}
        />
      )}
    </ConsolePage>
  );
}
