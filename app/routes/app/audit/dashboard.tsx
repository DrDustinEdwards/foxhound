import { Table } from "capsomer/react/table";
import { formatDate } from "capsomer/behavior/time";
import { useId, useRef, useState } from "react";
import { useSaveQueue } from "capsomer/react/form-hooks";
import { useShownFor } from "capsomer/react/hooks";
import { data, useNavigation } from "react-router";
import { ButtonLink } from "capsomer/react/link";
import { eq } from "drizzle-orm";
import { PageHead } from "capsomer/react/page-head";
import { Panel } from "capsomer/react/panel";
import { compareFigures, Delta, type DeltaValue } from "capsomer/react/delta";
import { Segmented } from "capsomer/react/segmented";
import { SaveBar } from "capsomer/react/save-bar";
import { Switch } from "capsomer/react/switch";
import "capsomer/button.css";
import "capsomer/delta.css";
import "capsomer/empty.css";
import "capsomer/page-head.css";
import "capsomer/panel.css";
import "capsomer/save-bar.css";
import "capsomer/segmented.css";
import "capsomer/switch.css";
import "capsomer/table.css";
import "~/site-header.css";

import { AuditSummary } from "~/components/audit/sections";
import { DemoForm, useDemoGuard } from "~/lib/demo/use-demo-guard";
import { accounts, getDb } from "~/db";
import { listAuditRuns } from "~/lib/audit/persist.server";
import { formatMoneyShort } from "@dustinedwards/site-runtime/money";
import { formatTotals, toStoredAuditRun } from "~/lib/audit/render";
import { accountScope, authContext } from "~/lib/auth/context";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { applyAuditSettings } from "~/lib/settings/apply.server";
import { LOOKBACK_OPTIONS, readAuditSettings } from "~/lib/settings/audit-settings";

import type { Route } from "./+types/dashboard";
import { noindexMeta } from "~/lib/seo/meta";
import { readForm } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { errorMessage, scrubText } from "@dustinedwards/site-runtime/log";

// THE SETTINGS CARD IS NOT A SECOND WRITER. It posts to this page's own action, which writes through applyAuditSettings, the one core /settings/audit and the MCP set_audit_settings tool already share, so there is one write path with two forms on it. It saves as each control changes, with no save button, and says Saving, Saved. or Save failed. beside it. The controls stay enabled during a save, with aria-busy on the group and Capsomer's busy state on the switch, and a change made mid-save is queued. The failure line shows no raw error code.
// A figure that could not be read on a run says so instead of a zero, in the table and in Since last run, which shows no comparison when either side is unread (compareTotals below).
// ONE LINE PER CURRENCY: each money figure is its totals per currency from money_by_currency, read through toStoredAuditRun as /audit/results/:id reads them, stacked one line per currency in currency-code order. Since last run compares each currency with the same currency on the last run. A run stored before that column has one figure that may have added currencies together, so it shows what it stored and no change is drawn against it.

export const meta = noindexMeta("Audit history - Foxhound");

export async function loader({ context }: Route.LoaderArgs) {
  const {
    auth: { membership },
    db,
  } = accountScope(context);

  // The last ten runs and the account's two settings are read together.
  const [runs, settingsRows] = await Promise.all([
    listAuditRuns(db, membership.accountId, 10),
    db
      .select({
        auditLookbackDays: accounts.auditLookbackDays,
        auditAutoRun: accounts.auditAutoRun,
      })
      .from(accounts)
      .where(eq(accounts.id, membership.accountId))
      .limit(1),
  ]);

  return {
    runs: runs.map((row) => {
      // The same mapping the stored-run page uses, so a figure reads the same here as on /audit/results/:id. Null where the scope was not read.
      const run = toStoredAuditRun(row);
      return {
        id: run.id,
        runAt: run.runAt,
        // NULL when the run stored none (compareTotals).
        currency: row.currency,
        perCurrency: row.moneyByCurrency !== null,
        failedInvoices: run.failedInvoices?.totals ?? null,
        failedOneTimePayments: run.failedOneTimePayments?.totals ?? null,
        // False on a run stored before the audit read one-time payments: "Not measured", never "Not read".
        oneTimePaymentsMeasured: run.oneTimePaymentsMeasured,
        openDisputes: run.disputes?.open.totals ?? null,
        mrr: run.health?.mrr ?? null,
        summary: run.summary,
      };
    }),
    settings: readAuditSettings(settingsRows[0] ?? { auditLookbackDays: null, auditAutoRun: null }),
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  const { membership } = context.get(authContext);
  // A failed write throws (the D1 batch lands or throws), so it is caught, logged whole, and answered 500 with the failure line on the page.
  try {
    const form = await readForm(request, BODY_MAX_BYTES);
    const result = await applyAuditSettings(getDb(env), membership.accountId, {
      lookbackDays: form.get("audit_lookback_days"),
      autoRun: form.get("audit_auto_run"),
    });
    // applyAuditSettings clamps both inputs and either writes or throws, so it has no refusal to report. Were one ever to come back, it is a failed save like any other: thrown, logged whole and answered 500 below.
    if (!result.ok) throw new Error(`audit settings refused: ${result.error}`);
    return data({ ok: true as const, ...result.state });
  } catch (err) {
    console.error("audit dashboard settings write failed:", scrubText(errorMessage(err)));
    return data({ ok: false as const }, { status: 500 });
  }
}

/** One currency's line of a Since last run row. */
interface TrendLine {
  currency: string;
  currentCents: number;
  previousCents: number;
  comparison: DeltaValue;
}

/** One run's side of a money row: its per-currency totals (null when the
 *  scope was not read), and whether the run stored them per currency. */
interface TrendSide {
  totals: readonly { currency: string; cents: number }[] | null;
  currency: string | null;
  perCurrency: boolean;
  /** False when the run was stored before the audit measured this figure. */
  measured?: boolean;
}

/**
 * A money row compared like with like, one line per currency: each currency's figure on this run against the same currency's on the last, through Capsomer's compareFigures, in currency-code order. A currency missing from one side is zero there, since the totals leave zeroes out.
 * Null, and so no change drawn, when either side is unread or was stored before money_by_currency: such a run's one figure may have added several currencies together, so a move against it would be a move nobody made.
 */
function compareTotals(
  current: TrendSide,
  previous: TrendSide,
  higherIsBetter: boolean,
): TrendLine[] | null {
  if (current.totals === null || previous.totals === null) return null;
  if (!current.perCurrency || !previous.perCurrency) return null;
  const cents = (side: readonly { currency: string; cents: number }[], currency: string) =>
    side.find((t) => t.currency === currency)?.cents ?? 0;
  const currencies = [
    ...new Set([...current.totals, ...previous.totals].map((t) => t.currency)),
  ].sort((a, b) => a.localeCompare(b));
  // No money on either run: one zero line in the run's currency, as a
  // single-currency run always showed.
  if (currencies.length === 0)
    currencies.push((current.currency ?? previous.currency ?? "usd").toLowerCase());
  return currencies.map((currency) => {
    const currentCents = cents(current.totals ?? [], currency);
    const previousCents = cents(previous.totals ?? [], currency);
    return {
      currency,
      currentCents,
      previousCents,
      comparison: compareFigures(currentCents, previousCents, {
        higherIsBetter,
      }),
    };
  });
}

type RunView = Route.ComponentProps["loaderData"]["runs"][number];

/** A stored figure, one line per currency, or "Not read" when the scope was not read on that run and "Not measured" when the run predates the scope: a zero that means unknown is forbidden. */
function Amount({
  totals,
  currency,
  measured = true,
}: Pick<TrendSide, "totals" | "currency" | "measured">) {
  if (totals === null)
    return <span className="fh-quiet">{measured ? "Not read" : "Not measured"}</span>;
  const lines = formatTotals(totals, currency ?? "usd");
  if (lines.length === 1) return <>{lines[0]}</>;
  return (
    <span className="fh-auditd-delta">
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </span>
  );
}

/** One trend row: the label, then this run against the last, then the move, one line per currency. With no like-for-like comparison (a scope unread, or a run stored as one total) it shows both runs' figures and no move. */
function TrendRow({
  label,
  current,
  previous,
  higherIsBetter,
}: {
  label: string;
  current: TrendSide;
  previous: TrendSide;
  higherIsBetter: boolean;
}) {
  const lines = compareTotals(current, previous, higherIsBetter);
  return (
    <div className="fh-auditd-line">
      <div className="fh-small fh-soft">{label}</div>
      {lines === null ? (
        <div className="fh-auditd-figures fh-mono fh-small">
          <span className="fh-text">
            <Amount {...current} />
          </span>
          <span className="fh-quiet">
            vs <Amount {...previous} />
          </span>
        </div>
      ) : (
        <div className="fh-auditd-figure">
          {lines.map((line) => (
            <div key={line.currency} className="fh-auditd-figures fh-mono fh-small">
              <span className="fh-text">{formatMoneyShort(line.currentCents, line.currency)}</span>
              <span className="fh-quiet">
                vs {formatMoneyShort(line.previousCents, line.currency)}
              </span>
              <Delta delta={line.comparison} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

type SaveResult = { ok: true; lookbackDays: number; autoRun: boolean } | { ok: false } | undefined;

export function AuditSettingsForm({
  defaultLookbackDays,
  defaultAutoRun,
  result,
  saving,
}: {
  defaultLookbackDays: number;
  defaultAutoRun: boolean;
  result: SaveResult;
  saving: boolean;
}) {
  const demo = useDemoGuard({ keepScroll: true });
  const [lookbackDays, setLookbackDays] = useState(String(defaultLookbackDays));
  const [autoRun, setAutoRun] = useState(defaultAutoRun);
  const formRef = useRef<HTMLFormElement>(null);
  const digestLabel = useId();
  const digestHelp = useId();

  // "Saved." clears after three seconds; a failure stays until the next try.
  const [shown] = useShownFor(result, 3000, (r) => r.ok);

  // The control has already changed in the page when its handler runs, so the
  // form posts the new value.
  // The controls are never disabled during a save, because disabling the
  // radio or switch that has focus throws focus to the page body. A change
  // made while a save is in flight is held and sent once that save settles
  // (Capsomer's useSaveQueue), so saves cannot land out of order and the
  // last value wins. In the demo ReadOnlyForm refuses the submit in place,
  // so no save ever starts and nothing is queued.
  const queueSave = useSaveQueue(() => formRef.current?.requestSubmit(), saving);
  const save = () => {
    if (demo.readOnly) formRef.current?.requestSubmit();
    else queueSave();
  };

  return (
    <DemoForm keepScroll method="post" ref={formRef}>
      <div aria-busy={saving || undefined}>
        <div className="fh-auditd-lookback">
          {/* The visible label repeats the legend's words, which name the group
            for a screen reader, so it is hidden from one to be read once. */}
          <div className="fh-mb-2 fh-small fh-medium fh-text" aria-hidden="true">
            Lookback period
          </div>
          <Segmented
            legend={<span className="cap-sr-only">Lookback period</span>}
            name="audit_lookback_days"
            value={lookbackDays}
            onChange={(next) => {
              if (next === lookbackDays) return;
              setLookbackDays(next);
              save();
            }}
            options={LOOKBACK_OPTIONS.map((n) => ({
              value: String(n),
              label: `${n} days`,
            }))}
          />
        </div>

        <div className="fh-auditd-digest">
          <div className="fh-pr-5">
            <div id={digestLabel} className="fh-mb-1 fh-small fh-text">
              Monthly audit digest
            </div>
            <p id={digestHelp} className="fh-tiny fh-quiet">
              Monthly, on the 1st. No extra charge.
            </p>
          </div>
          {/* Unchecked posts nothing, which the action reads as off. */}
          <Switch
            label={null}
            aria-labelledby={digestLabel}
            name="audit_auto_run"
            value="true"
            checked={autoRun}
            busy={saving}
            onCheckedChange={(next) => {
              setAutoRun(next);
              save();
            }}
            aria-describedby={digestHelp}
          />
        </div>
      </div>

      {/* Saves as each control changes: no button, "Saving…" while a save is out, then the
          result ("Saved." clears after three seconds; a failure stays until the next try). */}
      <SaveBar
        button={false}
        className="fh-audit-autosave"
        pending={saving}
        saved={shown?.ok === true && "Saved."}
        error={shown?.ok === false ? "Save failed." : null}
      />
    </DemoForm>
  );
}

function SettingsPanel({
  settings,
  result,
}: {
  settings: { lookbackDays: number; autoRun: boolean };
  result: SaveResult;
}) {
  const navigation = useNavigation();
  const saving =
    navigation.state === "submitting" && navigation.formMethod?.toUpperCase() === "POST";
  return (
    <div className="fh-mb-5-5">
      <Panel title="Settings">
        <AuditSettingsForm
          defaultLookbackDays={settings.lookbackDays}
          defaultAutoRun={settings.autoRun}
          result={result}
          saving={saving}
        />
      </Panel>
    </div>
  );
}

function RunNewAudit({ children }: { children: string }) {
  return (
    <ButtonLink to="/audit/connect" variant="primary">
      {children}
    </ButtonLink>
  );
}

export default function AuditDashboard({ loaderData, actionData }: Route.ComponentProps) {
  const { runs, settings } = loaderData;
  const result = actionData as SaveResult;

  if (runs.length === 0) {
    return (
      <div className="fh-auditd-page cap-admin-page" data-width="page">
        <div className="fh-mb-6">
          <div className="cap-empty" data-kind="nothing-yet">
            <div className="cap-empty-header">
              <h1 className="cap-empty-title">No audit runs yet</h1>
            </div>
            <div className="cap-empty-content">
              <RunNewAudit>Run first audit</RunNewAudit>
            </div>
          </div>
        </div>
        <SettingsPanel settings={settings} result={result} />
      </div>
    );
  }

  const last: RunView = runs[0];
  const previous: RunView | undefined = runs[1];
  const at = (run: RunView, totals: TrendSide["totals"], measured = true): TrendSide => ({
    totals,
    currency: run.currency,
    perCurrency: run.perCurrency,
    measured,
  });

  return (
    <div className="fh-auditd-page cap-admin-page" data-width="page">
      <div className="fh-mb-6">
        <PageHead title="Audit history" actions={<RunNewAudit>Run new audit</RunNewAudit>} />
      </div>

      <AuditSummary summary={last.summary} />

      {previous ? (
        <div className="fh-mb-5-5">
          <Panel title="Since last run">
            <TrendRow
              label="Failed invoices"
              current={at(last, last.failedInvoices)}
              previous={at(previous, previous.failedInvoices)}
              higherIsBetter={false}
            />
            <TrendRow
              label="Failed one-time payments"
              current={at(last, last.failedOneTimePayments, last.oneTimePaymentsMeasured)}
              previous={at(
                previous,
                previous.failedOneTimePayments,
                previous.oneTimePaymentsMeasured,
              )}
              higherIsBetter={false}
            />
            <TrendRow
              label="MRR"
              current={at(last, last.mrr)}
              previous={at(previous, previous.mrr)}
              higherIsBetter
            />
            <TrendRow
              label="Open disputes"
              current={at(last, last.openDisputes)}
              previous={at(previous, previous.openDisputes)}
              higherIsBetter={false}
            />
          </Panel>
        </div>
      ) : null}

      <div className="fh-mb-5-5">
        <Panel title="History" flush>
          <Table caption="Audit runs" captionHidden reflow>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col" data-num="">
                  Failed invoices
                </th>
                <th scope="col" data-num="">
                  Failed one-time
                </th>
                <th scope="col" data-num="">
                  Disputes
                </th>
                <th scope="col" data-num="">
                  MRR
                </th>
                <th scope="col" data-num="">
                  <span className="cap-sr-only">View</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id}>
                  <th scope="row">{formatDate(run.runAt, { style: "medium" }) ?? ""}</th>
                  <td data-label="Failed invoices" data-num="" className="fh-mono">
                    <Amount totals={run.failedInvoices} currency={run.currency} />
                  </td>
                  <td data-label="Failed one-time" data-num="" className="fh-mono">
                    <Amount
                      totals={run.failedOneTimePayments}
                      currency={run.currency}
                      measured={run.oneTimePaymentsMeasured}
                    />
                  </td>
                  <td data-label="Disputes" data-num="" className="fh-mono">
                    <Amount totals={run.openDisputes} currency={run.currency} />
                  </td>
                  <td data-label="MRR" data-num="" className="fh-mono">
                    <Amount totals={run.mrr} currency={run.currency} />
                  </td>
                  <td data-label="View" data-num="">
                    <ButtonLink to={`/audit/results/${run.id}`} variant="link">
                      View
                      <span className="cap-sr-only">
                        {" "}
                        the run of {formatDate(run.runAt, { style: "medium" }) ?? ""}
                      </span>
                    </ButtonLink>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      </div>

      <SettingsPanel settings={settings} result={result} />
    </div>
  );
}
