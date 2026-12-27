import { eq } from "drizzle-orm";
import { data, redirect, useActionData, useNavigation } from "react-router";
import { Alert } from "capsomer/react/banner";
import { Panel } from "capsomer/react/panel";
import "capsomer/banner.css";
import "capsomer/panel.css";

import {
  DisputeFeesSection,
  PaymentMethodSection,
  RecoverySection,
} from "~/components/billing-sections";
import { LedgerFreeRow, LedgerLineItemRow } from "~/components/billing-ledger-row";
import { accounts, type Db } from "~/db";
import { isOwner } from "~/lib/auth";
import { accountScope } from "~/lib/auth/context";
import { buildDisputeFeeRows, buildRecoveryHistory } from "~/lib/billing/page.server";
import {
  createBillingSetupSession,
  ensurePlatformCustomer,
  finalizeBillingSetupSession,
  getDefaultCard,
  storePlatformCustomer,
} from "~/lib/billing/platform-customer";
import { getBillingPreview } from "~/lib/billing/preview.server";
import { getBillingLedger, listBillingInvoices } from "~/lib/billing/queries.server";

import { ConsolePage } from "~/components/console-page";
import type { Route } from "./+types/index";
import { noindexMeta } from "~/lib/seo/noindex";
import { readForm } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { errorMessage } from "@dustinedwards/site-runtime/log";

// PRICING.md requires the evidence ledger ("action -> recovery -> fee for every charge"). The loader is read-only.

export const meta = noindexMeta("Billing - Foxhound");

async function loadAccountBillingRow(db: Db, accountId: string) {
  const rows = await db
    .select({ platformStripeCustomerId: accounts.platformStripeCustomerId, name: accounts.name })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  return rows[0] ?? null;
}

export async function loader({ context, request }: Route.LoaderArgs) {
  const { env, auth, db, accountId } = accountScope(context);

  // Return leg of the Stripe setup session: finalize once, then redirect so a refresh never reprocesses it. session_id is an unauthenticated URL param, so finalize is given our stored customer id: a foreign session mutates nothing.
  const sessionId = new URL(request.url).searchParams.get("session_id");
  if (sessionId) {
    // Neither the demo nor an admin viewing as a merchant finalizes a card.
    if (auth.isDemo || auth.viewingAs) throw redirect("/billing");
    const accountRow = await loadAccountBillingRow(db, accountId);
    await finalizeBillingSetupSession(env, {
      sessionId,
      expectedCustomerId: accountRow?.platformStripeCustomerId ?? null,
    }).catch((err) => {
      console.error("billing setup finalize failed:", errorMessage(err));
    });
    throw redirect("/billing");
  }

  const [accountRow, ledger, invoices, preview] = await Promise.all([
    loadAccountBillingRow(db, accountId),
    getBillingLedger(db, accountId),
    listBillingInvoices(db, accountId),
    getBillingPreview(db, accountId, Date.now()),
  ]);

  // A Stripe read: none in the demo or before setup.
  const customerId = accountRow?.platformStripeCustomerId ?? null;
  const card = customerId && !auth.isDemo ? await getDefaultCard(env, customerId) : null;

  return {
    card,
    preview,
    recoveryHistory: buildRecoveryHistory(invoices, ledger.lineItems),
    disputeFees: buildDisputeFeeRows(invoices, ledger.lineItems, preview.pendingDisputeFees),
    ledger,
  };
}

export async function action({ context, request }: Route.ActionArgs) {
  const { env, auth, db, accountId } = accountScope(context);

  // OWNERS ONLY: this card pays every fee the account owes.
  if (!isOwner(auth.membership)) {
    return data({ error: "Only the account owner can set up billing." }, { status: 403 });
  }

  const form = await readForm(request, BODY_MAX_BYTES);
  if (String(form.get("intent") ?? "") !== "setup_billing") {
    return data({ error: "Unknown action." }, { status: 400 });
  }

  try {
    const accountRow = await loadAccountBillingRow(db, accountId);
    const existingCustomerId = accountRow?.platformStripeCustomerId ?? null;
    const customerId = await ensurePlatformCustomer(env, {
      existingCustomerId,
      accountId,
      accountName: accountRow?.name ?? null,
    });

    if (!existingCustomerId) await storePlatformCustomer(env, accountId, customerId);

    if (!env.BETTER_AUTH_URL) throw new Error("BETTER_AUTH_URL is not set");
    const session = await createBillingSetupSession(env, {
      customerId,
      successUrl: `${env.BETTER_AUTH_URL}/billing?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${env.BETTER_AUTH_URL}/billing`,
    });
    return redirect(session.url);
  } catch (err) {
    // Stripe's and D1's messages stay in the log; the merchant gets one sentence.
    console.error("billing setup start failed:", errorMessage(err));
    return data({ error: "Could not start billing setup. Please try again." }, { status: 400 });
  }
}

export default function Billing({ loaderData }: Route.ComponentProps) {
  const { card, preview, recoveryHistory, disputeFees, ledger } = loaderData;
  const actionData = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";

  const entries = [
    ...ledger.lineItems.map((entry) => ({
      date: entry.lineItem.createdAt,
      node: <LedgerLineItemRow key={entry.lineItem.id} entry={entry} />,
    })),
    ...ledger.freeRecoveries.map((entry) => ({
      date: entry.recoveredPayment.recoveredAt,
      node: <LedgerFreeRow key={entry.recoveredPayment.id} entry={entry} />,
    })),
  ].sort((a, b) => b.date.getTime() - a.date.getTime());

  return (
    <ConsolePage title="Billing" width="narrow">
      {actionData && "error" in actionData ? (
        <div className="fh-mb-6">
          <Alert tone="crit">{actionData.error}</Alert>
        </div>
      ) : null}

      <div className="cap-stack" data-gap="6">
        <RecoverySection
          attributedThisMonth={preview.attributedThisMonth}
          estimatedRecoveryFees={preview.estimatedRecoveryFees}
          nextRunAtMs={preview.nextRunAtMs}
          accountBillingState={preview.accountBillingState}
          rows={recoveryHistory}
        />

        <DisputeFeesSection
          estimatedDisputeFees={preview.estimatedDisputeFees}
          nextRunAtMs={preview.nextRunAtMs}
          accountBillingState={preview.accountBillingState}
          rows={disputeFees}
        />

        <PaymentMethodSection card={card} busy={busy} />

        <Panel title="Evidence Ledger">
          {entries.length === 0 ? (
            <p className="fh-small fh-quiet">Nothing to show yet.</p>
          ) : (
            <ol className="fh-ledger">{entries.map((e) => e.node)}</ol>
          )}
        </Panel>
      </div>
    </ConsolePage>
  );
}
