import { dateRange } from "capsomer/behavior/time";
import { BADGE_PILL } from "~/lib/recovery/labels";
import { Table } from "capsomer/react/table";
import { Alert, Banner } from "capsomer/react/banner";
import { Empty } from "capsomer/react/empty";
import { Field } from "capsomer/react/field";
import { Panel } from "capsomer/react/panel";
import { RecordFacts } from "capsomer/react/record-facts";
import { Row, RowList } from "capsomer/react/row-list";
import { Select } from "capsomer/react/select";
import { Pill } from "capsomer/react/status";
import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/field.css";
import "capsomer/record-facts.css";
import "capsomer/select.css";
import "capsomer/status.css";
import { ButtonLink } from "capsomer/react/link";
import { Time } from "capsomer/react/time";
import { data, Form, useNavigation } from "react-router";

import { ViewAsForm } from "~/components/admin-merchants-parts";
import { getDb } from "~/db";
import { PAUSE_REASON_BRAKE } from "~/lib/admin/brake";
import {
  getMerchantActionTarget,
  getMerchantDetail,
  listAdjustmentCurrencies,
} from "~/lib/admin/merchants.server";
import {
  holdAfterRelease,
  setBillingExempt,
  setProcessingPaused,
} from "~/lib/admin/merchant-controls.server";
import { merchantCancelHref } from "~/lib/admin/merchants";
import { adminContext } from "~/lib/admin/context";
import { createAdjustment } from "~/lib/billing/adjustment";
import { BILLING_INVOICE_STATUS_LABELS, billingInvoiceStatusTone } from "~/lib/billing/labels";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { parseMoneyInput, formatMoney } from "@dustinedwards/site-runtime/money";
import type { AdminHandle } from "~/lib/admin/page";

import type { Route } from "./+types/detail";
import { NOINDEX } from "~/lib/seo/noindex";
import { readForm } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";

export const handle: AdminHandle<{ account: { name: string | null; id: string } }> = {
  page: (data) => data.account.name ?? data.account.id,
};

export function meta({ loaderData }: Route.MetaArgs) {
  const name = loaderData ? (loaderData.account.name ?? loaderData.account.id) : "Merchant";
  return [{ title: `${name} - Foxhound admin` }, NOINDEX];
}

export async function loader({ context, params }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const db = getDb(env);
  const detail = await getMerchantDetail(db, params.id);
  if (!detail) throw new Response("Not Found", { status: 404 });
  // Fresh per render: a double submit reuses it (createAdjustment dedupes).
  return { ...detail, adjustmentToken: crypto.randomUUID() };
}

interface ActionResult {
  ok: boolean;
  error?: string;
  adjustmentInvoiceId?: string;
}

// Every action here writes an admin_audit_log row.
/** A switch's posted value, or null: a missing or mangled one must not read as "off". */
function postedSwitch(form: FormData, field: string): boolean | null {
  const posted = form.get(field);
  return posted === "true" ? true : posted === "false" ? false : null;
}

const staleForm = () =>
  data<ActionResult>({ ok: false, error: "Reload the page and try again." }, { status: 400 });

export async function action({ context, request, params }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  const auth = context.get(adminContext);
  const db = getDb(env);
  const accountId = params.id;

  // The loader's 404 does not cover a post: actions run without it.
  const target = await getMerchantActionTarget(db, accountId);
  if (!target) {
    return data<ActionResult>(
      { ok: false, error: "That merchant was not found. Nothing was changed." },
      { status: 404 },
    );
  }

  const form = await readForm(request, BODY_MAX_BYTES);
  const intent = String(form.get("intent") ?? "");

  // Change and audit row commit as one batch. A toggle the flag already holds changes and records nothing.
  if (intent === "toggle-billing-exempt") {
    const nextExempt = postedSwitch(form, "nextExempt");
    if (nextExempt === null) return staleForm();
    if (target.billingExempt === nextExempt) return data<ActionResult>({ ok: true });
    await setBillingExempt(env, accountId, nextExempt, new Date(), {
      actorEmail: auth.email,
      action: nextExempt ? "merchant.billing_exempt.enable" : "merchant.billing_exempt.disable",
      metadata: { accountId },
    });
    return data<ActionResult>({ ok: true });
  }

  if (intent === "toggle-processing-paused") {
    const nextPaused = postedSwitch(form, "nextPaused");
    if (nextPaused === null) return staleForm();
    if (target.processingPaused === nextPaused) return data<ActionResult>({ ok: true });
    await setProcessingPaused(db, accountId, nextPaused, {
      actorEmail: auth.email,
      action: nextPaused ? "merchant.processing.pause" : "merchant.processing.resume",
      metadata: { accountId },
    });
    return data<ActionResult>({ ok: true });
  }

  // A brake-paused merchant kept paused for its own reasons, in one write: resuming it first and pausing it again
  // would let a run reach it in between.
  if (intent === "hold-after-release") {
    if (!target.processingPaused || target.pauseReason !== PAUSE_REASON_BRAKE)
      return data<ActionResult>({ ok: true });
    await holdAfterRelease(db, accountId, {
      actorEmail: auth.email,
      action: "merchant.processing.pause",
      metadata: { accountId, heldAfterRelease: true },
    });
    return data<ActionResult>({ ok: true });
  }

  if (intent === "create-adjustment") {
    const direction = String(form.get("direction") ?? "");
    const currency = String(form.get("currency") ?? "")
      .trim()
      .toLowerCase();
    const description = String(form.get("description") ?? "").trim();
    // In the currency's minor units: 100 yen is 100, not 10,000.
    const magnitudeCents = currency
      ? parseMoneyInput(String(form.get("amount") ?? ""), currency)
      : null;
    const idempotencyToken = String(form.get("idempotencyToken") ?? "");

    if (
      !magnitudeCents ||
      !currency ||
      !description ||
      !idempotencyToken ||
      (direction !== "credit" && direction !== "correction")
    ) {
      return data<ActionResult>(
        { ok: false, error: "Enter a nonzero amount, a currency, and a reason." },
        { status: 400 },
      );
    }

    if (!(await listAdjustmentCurrencies(db, accountId)).has(currency)) {
      return data<ActionResult>(
        {
          ok: false,
          error: `This merchant has no invoices in ${currency.toUpperCase()}. Use their home currency or one they are billed in.`,
        },
        { status: 400 },
      );
    }

    const amountCents = direction === "credit" ? -magnitudeCents : magnitudeCents;
    const result = await createAdjustment(env, {
      accountId,
      currency,
      amountCents,
      description,
      actorEmail: auth.email,
      idempotencyToken,
      now: new Date(),
    });
    return data<ActionResult>({ ok: true, adjustmentInvoiceId: result.invoiceId });
  }

  return data<ActionResult>({ ok: false, error: "Unknown action." }, { status: 400 });
}

const INVOICES_HEADING_ID = "admin-merchant-invoices";

function ActionButton({ children }: { children: React.ReactNode }) {
  const busy = useNavigation().state !== "idle";
  return (
    <button type="submit" disabled={busy} className="cap-btn">
      {children}
    </button>
  );
}

function AdjustmentForm({
  defaultCurrency,
  actionData,
  idempotencyToken,
}: {
  defaultCurrency: string;
  actionData: ActionResult | undefined;
  idempotencyToken: string;
}) {
  const busy = useNavigation().state !== "idle";
  return (
    <Form method="post" className="cap-stack">
      <input type="hidden" name="intent" value="create-adjustment" />
      <input type="hidden" name="idempotencyToken" value={idempotencyToken} />
      {actionData?.error ? <Alert>{actionData.error}</Alert> : null}
      {actionData?.adjustmentInvoiceId ? <Banner tone="ok">Adjustment recorded.</Banner> : null}
      <div className="cap-cluster" data-align="start">
        <Field label="Direction">
          <Select
            native
            name="direction"
            defaultValue="credit"
            options={[
              { value: "credit", label: "Credit merchant (reduces what they owe)" },
              { value: "correction", label: "Correction (increases what they owe)" },
            ]}
          />
        </Field>
        <Field label="Amount" size="short">
          <input
            name="amount"
            type="text"
            inputMode="decimal"
            placeholder="0.00"
            required
            className="cap-input"
          />
        </Field>
        <Field label="Currency" size="short">
          <input
            name="currency"
            type="text"
            defaultValue={defaultCurrency}
            required
            className="cap-input"
          />
        </Field>
      </div>
      <Field
        label="Reason"
        help="Adjustments never touch Stripe: they are internal ledger entries only, never a card charge or refund."
      >
        <textarea
          name="description"
          rows={2}
          required
          placeholder="Goodwill credit for a delayed dunning email; error correction for..."
          className="cap-input"
        />
      </Field>
      <div>
        <button type="submit" disabled={busy} className="cap-btn" data-variant="primary">
          Record adjustment
        </button>
      </div>
    </Form>
  );
}

export default function AdminMerchantDetail({ loaderData, actionData }: Route.ComponentProps) {
  const {
    account,
    connections,
    recoveryActivity,
    disputeActivity,
    recentInvoices,
    adjustmentToken,
  } = loaderData;

  return (
    <div className="cap-stack" data-gap="6">
      <Panel
        title="Account"
        actions={
          <>
            {account.cancelledAt ? <Pill {...BADGE_PILL.failure}>Canceled</Pill> : null}
            {account.billingExempt ? <Pill {...BADGE_PILL.neutral}>Billing exempt</Pill> : null}
            {account.processingPaused ? (
              <Pill {...BADGE_PILL.failure}>
                {account.pauseReason === PAUSE_REASON_BRAKE
                  ? "Paused by brake"
                  : "Processing paused"}
              </Pill>
            ) : null}
            {!account.cancelledAt && !account.billingExempt && !account.processingPaused ? (
              <Pill {...BADGE_PILL.success}>Normal</Pill>
            ) : null}
          </>
        }
      >
        <div className="cap-stack">
          <RecordFacts
            facts={[
              { label: "Account id", value: account.id, mono: true },
              { label: "Created", value: <Time at={account.createdAt} empty="unknown" tip /> },
              ...(account.cancelledAt
                ? [
                    {
                      label: "Canceled",
                      value: <Time at={account.cancelledAt} empty="never" tip />,
                    },
                  ]
                : []),
              {
                label: "Platform Stripe customer",
                value: account.platformStripeCustomerId ?? "not set up",
                mono: account.platformStripeCustomerId !== null,
              },
            ]}
          />

          <div className="cap-cluster">
            <Form method="post">
              <input type="hidden" name="intent" value="toggle-billing-exempt" />
              <input type="hidden" name="nextExempt" value={String(!account.billingExempt)} />
              <ActionButton>
                {account.billingExempt ? "Remove billing exemption" : "Exempt from billing"}
              </ActionButton>
            </Form>

            <Form method="post">
              <input type="hidden" name="intent" value="toggle-processing-paused" />
              <input type="hidden" name="nextPaused" value={String(!account.processingPaused)} />
              <ActionButton>
                {account.processingPaused ? "Resume processing" : "Pause processing"}
              </ActionButton>
            </Form>

            <ViewAsForm accountId={account.id} who={account.name ?? account.id} />

            {/* The list's typed confirm page is cancel's one writer route. */}
            {!account.cancelledAt ? (
              <ButtonLink to={merchantCancelHref(account.id)} variant="danger">
                Cancel merchant
              </ButtonLink>
            ) : null}
          </div>

          {/* Re-pausing a still-marked row keeps 'brake' (buildSetProcessingPaused), so the next Release undoes it. */}
          {account.processingPaused && account.pauseReason === PAUSE_REASON_BRAKE ? (
            <Banner tone="warn">
              The global emergency brake paused this account, not a person. Resuming here takes it
              off the brake&apos;s books for good, and a later Release will leave it alone. Pausing
              it again while the brake still holds it keeps the brake marker, so that pause will NOT
              survive the next Release.
              <Form method="post">
                <input type="hidden" name="intent" value="hold-after-release" />
                <ActionButton>Keep paused after Release</ActionButton>
              </Form>
            </Banner>
          ) : null}
        </div>
      </Panel>

      <Panel title="Record a billing adjustment">
        <AdjustmentForm
          defaultCurrency={account.currency ?? "usd"}
          actionData={actionData}
          idempotencyToken={adjustmentToken}
        />
      </Panel>

      <Panel title="Stripe connections" flush={connections.length > 0}>
        {connections.length === 0 ? (
          <Empty kind="nothing-yet" title="No Stripe connections." flush />
        ) : (
          <RowList label="Stripe connections">
            {connections.map((c) => (
              <Row
                key={c.id}
                title={c.name ?? c.stripeUserId}
                meta={<span className="fh-mono">{c.stripeUserId}</span>}
                actions={
                  <>
                    {c.isPrimary && !c.disconnectedAt ? (
                      <Pill {...BADGE_PILL.neutral}>Primary</Pill>
                    ) : null}
                    <Pill {...BADGE_PILL[c.disconnectedAt ? "failure" : "success"]}>
                      {c.disconnectedAt ? "Disconnected" : "Active"}
                    </Pill>
                  </>
                }
              />
            ))}
          </RowList>
        )}
      </Panel>

      <div className="fh-halves">
        <Panel title="Recovery activity" size="sm">
          <p className="fh-small fh-quiet">
            <span className="fh-mono fh-text">{recoveryActivity.activeCount}</span> active,{" "}
            <span className="fh-mono fh-text">{recoveryActivity.recoveredCount}</span> recovered
          </p>
        </Panel>
        <Panel title="Dispute activity" size="sm">
          <p className="fh-small fh-quiet">
            <span className="fh-mono fh-text">{disputeActivity.openCount}</span> open,{" "}
            <span className="fh-mono fh-text">{disputeActivity.resolvedWonCount}</span> won,{" "}
            <span className="fh-mono fh-text">{disputeActivity.resolvedLostCount}</span> lost
          </p>
        </Panel>
      </div>

      <Panel title="Recent invoices" headingId={INVOICES_HEADING_ID} flush>
        {recentInvoices.length === 0 ? (
          <Empty kind="nothing-yet" title="No invoices yet." />
        ) : (
          <Table
            caption="This merchant's recent invoices."
            captionHidden
            labelledBy={INVOICES_HEADING_ID}
            reflow="medium"
          >
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col" data-num="">
                  Total
                </th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {recentInvoices.map((inv) => (
                <tr key={inv.id}>
                  <th scope="row" className="fh-regular">
                    {dateRange(inv.periodStart, inv.periodEnd, { style: "medium" })}
                  </th>
                  <td data-label="Total" data-num="">
                    {formatMoney(inv.totalCents, inv.currency)}
                  </td>
                  <td data-label="Status">
                    <Pill {...BADGE_PILL[billingInvoiceStatusTone(inv.status)]}>
                      {BILLING_INVOICE_STATUS_LABELS[inv.status] ?? inv.status}
                    </Pill>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
    </div>
  );
}
