import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import { redirect } from "react-router";
import { ButtonLink } from "capsomer/react/link";
import { PageHead } from "capsomer/react/page-head";
import { Time } from "capsomer/react/time";
import { Panel } from "capsomer/react/panel";
import "capsomer/button.css";
import "capsomer/page-head.css";
import "capsomer/panel.css";

import {
  AuditHealthSection,
  AuditRecoverySection,
  AuditSummary,
  AuditTruncationNote,
  recoverableTotals,
} from "~/components/audit/sections";
import { AuditDisputesSection, showDisputesSection } from "~/components/audit/disputes-section";
import { Lines, type CtaState } from "~/components/audit/section-parts";
import { getDb } from "~/db";
import { saveAuditRun } from "~/lib/audit/persist.server";
import {
  anyAbove,
  failedPaymentTotals,
  formatTotals,
  toAuditRunView,
  type AuditRunView,
} from "~/lib/audit/render";
import { runFullAudit } from "~/lib/audit/run.server";
import { getConnectedStripe } from "~/lib/stripe/client";
import { getSession, resolveActiveMembership } from "~/lib/auth";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import {
  DISPUTE_FEE_CAP_LABEL,
  DISPUTE_FEE_PERCENT,
  RECOVERY_FEE_PERCENT,
} from "~/lib/billing/page";
import { AUDIT_LOOKBACK_DAYS, ONE_TIME_MAX_AGE_DAYS, RECOVERY_MAX_AGE_DAYS } from "~/lib/constants";
import { AUDIT_GRANT_MINUTES } from "~/lib/marketing/audit-access";
import { readAccountAuditSettings } from "~/lib/settings/audit-settings.server";
import { findLiveAttachment } from "~/lib/stripe/connections.server";
import { readAuditGrantCookie } from "~/lib/stripe/state-cookie";

import { noindexMeta } from "~/lib/seo/noindex";
import type { Route } from "./+types/results";
import "~/audit-tool.css";

// The live run. THE ENGINE RUNS AT RENDER: the loader calls `runAudit` on EVERY load from the OAuth cookie, never reading back a stored row, so a reload inside the cookie's five minutes re-runs five Stripe reads and one AI call. Treating `audit_runs` as a cache would change behavior; the shareable-by-id page is the only reader of a stored run. The stored row is keyed on the grant, so those reloads file one run, not one each.
// AN ANONYMOUS RUN LEAVES BEHIND NOTHING: no account, no membership, no connection row, no outcome, no billing line; its only anonymous write is an AI-cost row with a null account id. This route creates no billable path (PRICING rev 3 keeps the audit free).
// PERSISTENCE NEEDS ONE CHECK: a run is stored only when a signed-in account resolves AND the audited Stripe account is live on the caller's ACTIVE account, so a merchant auditing somebody else's Stripe account never files that account's MRR, disputes and failed invoices into their own history; the page says plainly when it did not store.

// Hydrates: this page has client logic (root.tsx renders <Scripts/> only for a route that says so).
export const handle = { hydrate: true };

// A token-gated render of somebody's live financials. Never indexable.
export const meta = noindexMeta("Your Stripe Audit - Foxhound");

/** Why a completed run was not written to history. Null means it was. */
type NotSavedReason = "anonymous" | "not_your_account";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const url = new URL(request.url);

  const grant = await readAuditGrantCookie(env, request);
  const queryAccountId = url.searchParams.get("account");
  // No cookie or no account id means the five-minute grant is gone, and the only way back is a fresh authorization.
  if (!grant || !queryAccountId) {
    throw redirect("/audit/connect?error=session_expired");
  }
  // THE ACCOUNT IS THE ONE STRIPE NAMED, NEVER THE QUERY'S. The visitor can edit `?account=`, while the token reads whichever account granted it; editing the id would file one account's numbers under another's id in the caller's history. The query is checked against the sealed id. A mismatch is refused like a stale link, naming no account and no holder.
  if (queryAccountId !== grant.stripeAccountId) {
    throw redirect("/audit/connect?error=invalid_state");
  }
  const { accessToken, stripeAccountId } = grant;

  const db = getDb(env);
  const session = await getSession(env, request);
  const membership = session
    ? await resolveActiveMembership(db, session.user.id, session.session.activeAccountId ?? null)
    : null;

  // The account's own lookback for a signed-in visitor, the default for everyone else.
  const lookbackDays = membership
    ? (await readAccountAuditSettings(db, membership.accountId)).lookbackDays
    : AUDIT_LOOKBACK_DAYS;

  const ranAt = new Date();
  const { result, summary } = await runFullAudit(
    env,
    getConnectedStripe(accessToken),
    stripeAccountId,
    lookbackDays,
    ranAt,
  );

  let notSaved: NotSavedReason | null = "anonymous";

  if (membership) {
    // Is the audited Stripe account the one this account actually holds? Asked through the SAME predicate both connect branches use, with the caller's held set narrowed to the active account, so "held by caller" means "live on the account this run would be filed under".
    const attachment = await findLiveAttachment(db, stripeAccountId, [membership.accountId]);
    if (attachment.status === "held_by_caller") {
      await saveAuditRun(env, result, {
        accountId: membership.accountId,
        isAuthenticated: true,
        summary: summary.summary,
        now: ranAt,
        // One row per grant: a reload, back/forward or revalidation inside the
        // five minutes files the first run only.
        runId: await sha256Hex(
          `audit-grant:${grant.issuedAt}:${stripeAccountId}:${membership.accountId}`,
        ),
      });
      notSaved = null;
    } else {
      notSaved = "not_your_account";
    }
  }

  return {
    run: toAuditRunView(result, summary.summary),
    notSaved,
    signedIn: Boolean(membership),
  };
}

function WhatsNext({
  signedIn,
  notSaved,
  anyFailed,
}: {
  signedIn: boolean;
  notSaved: NotSavedReason | null;
  anyFailed: boolean;
}) {
  if (signedIn) {
    return (
      <Panel title="What's Next">
        {notSaved === null ? (
          <ButtonLink to="/audit/dashboard">View audit history</ButtonLink>
        ) : (
          // Said out loud: a run that quietly did not save would mislead like a zero that means unknown.
          <p className="fh-small fh-soft">
            This run was not saved to your audit history, because the Stripe account you just
            authorized is not the one connected to your Foxhound account. The numbers above are
            correct for the account you authorized.
          </p>
        )}
      </Panel>
    );
  }

  // Signed out: the way on is /signup, the page's one button.
  return (
    <div className="cap-stack" data-gap="4">
      <h2 className="fh-section fh-semibold fh-text">
        {anyFailed ? "Start Recovering These Payments" : "Start With Foxhound"}
      </h2>
      <p className="fh-body fh-relaxed fh-soft">
        Foxhound is free until it recovers a payment or wins a dispute. You pay{" "}
        {RECOVERY_FEE_PERCENT}% of what it recovers, and {DISPUTE_FEE_PERCENT}% of a dispute it
        wins, up to {DISPUTE_FEE_CAP_LABEL}.
        {anyFailed
          ? ` It starts on invoices that failed in the last ${RECOVERY_MAX_AGE_DAYS} days, and one-time payments that failed in the last ${ONE_TIME_MAX_AGE_DAYS}.`
          : null}
      </p>
      <div>
        <ButtonLink to="/signup" variant="primary">
          {anyFailed ? "Recover These Payments" : "Create your account"}
        </ButtonLink>
      </div>
    </div>
  );
}

/** The answer first: up to four figures from the run. A scope that was not read is left out, never shown as zero. */
function TopFigures({ run }: { run: AuditRunView }) {
  const cur = run.currency;
  // Both kinds of failed payment were read, or the total would be part of one passed off as whole.
  const allFailedRead = run.failedInvoices !== null && run.failedOneTimePayments !== null;
  const failed = failedPaymentTotals(run);
  const figures: [string, readonly string[]][] = [
    ...(allFailedRead
      ? ([
          ["Failed payments", formatTotals(failed, cur)],
          ["Estimated recoverable", formatTotals(recoverableTotals(failed), cur)],
        ] as [string, readonly string[]][])
      : []),
    ...(run.disputes
      ? ([["Open disputes", formatTotals(run.disputes.open.totals, cur)]] as [
          string,
          readonly string[],
        ][])
      : []),
    ...(run.expiringCards
      ? ([["On expiring cards", formatTotals(run.expiringCards.mrrAtRisk, cur)]] as [
          string,
          readonly string[],
        ][])
      : []),
  ];
  if (figures.length === 0) return null;
  return (
    <dl className="fh-facts fh-mb-6">
      {figures.map(([label, lines]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            <Lines lines={lines} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default function AuditResults({ loaderData }: Route.ComponentProps) {
  const { run, notSaved, signedIn } = loaderData;
  const ctaState: CtaState = signedIn ? "active" : "unauthenticated";

  // Capsomer's page class sets the width and gutters; the text stays Foxhound's 16px (--fs-page, app.css). The page sits under the marketing shell, which is not a Capsomer family, so it names the amber family itself, as the legal pages do.
  return (
    <div className="fh-results-block fh-cap cap-page" data-cap-site="foxhound" data-family="amber">
      <div className="fh-mb-6">
        <PageHead title={`Your Last ${run.lookbackDays} Days in Stripe`} />
        <p className="fh-mt-3 fh-small fh-soft">
          Run <Time at={run.runAt} tip />.
          {signedIn ? null : <> These results last {AUDIT_GRANT_MINUTES} minutes.</>}
        </p>
      </div>

      <TopFigures run={run} />
      <AuditSummary summary={run.summary} />
      <AuditTruncationNote truncatedReads={run.truncatedReads} />
      <AuditRecoverySection run={run} ctaState={ctaState} />
      {showDisputesSection(run) ? <AuditDisputesSection run={run} ctaState={ctaState} /> : null}
      <AuditHealthSection run={run} />

      <WhatsNext
        signedIn={signedIn}
        notSaved={notSaved}
        anyFailed={anyAbove(failedPaymentTotals(run))}
      />
    </div>
  );
}
