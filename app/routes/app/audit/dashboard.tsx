import { Table } from "capsomer/react/table";
import { formatDate } from "capsomer/behavior/time";
import { useId, useRef, useState } from "react";
import { useSaveQueue } from "capsomer/react/form-hooks";
import { useShownFor } from "capsomer/react/hooks";
import { data, useNavigation } from "react-router";
import { Empty } from "capsomer/react/empty";
import { ButtonLink } from "capsomer/react/link";
import { Panel } from "capsomer/react/panel";
import { compareFigures, Delta, type DeltaValue } from "capsomer/react/delta";
import { Segmented } from "capsomer/react/segmented";
import { SaveBar } from "capsomer/react/save-bar";
import { Switch } from "capsomer/react/switch";
import "capsomer/button.css";
import "capsomer/delta.css";
import "capsomer/empty.css";
import "capsomer/panel.css";
import "capsomer/save-bar.css";
import "capsomer/segmented.css";
import "capsomer/switch.css";
import "capsomer/table.css";
import "~/site-header.css";

import {
  RUN_AUDIT_INTENT,
  RunAuditAlert,
  RunAuditButton,
} from "~/components/audit/run-audit-button";
import { AuditSummary } from "~/components/audit/sections";
import { runAuditPost } from "~/lib/audit/run-now.server";
import { DemoForm, useDemoGuard } from "~/lib/demo/use-demo-guard";
import { listAuditRuns } from "~/lib/audit/persist.server";
import { formatMoneyShort } from "@dustinedwards/site-runtime/money";
import { formatTotals, toStoredAuditRun } from "~/lib/audit/render";
import { accountScope } from "~/lib/auth/context";
import { applyAuditSettings } from "~/lib/settings/apply.server";
import { LOOKBACK_OPTIONS } from "~/lib/settings/audit-settings";
import { readAccountAuditSettings } from "~/lib/settings/audit-settings.server";

import { ConsolePage } from "~/components/console-page";
import type { Route } from "./+types/dashboard";
import { noindexMeta } from "~/lib/seo/noindex";
import { readForm } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { errorMessage, scrubText } from "@dustinedwards/site-runtime/log";

// The settings card posts to this page's action and writes through applyAuditSettings, the one write path /settings/audit and MCP share. It saves on each change.
// A figure that could not be read says so instead of zero, and draws no comparison (compareTotals).
// ONE LINE PER CURRENCY, from money_by_currency. A run stored before that column has one figure that may mix currencies, so no change is drawn against it.

export const meta = noindexMeta("Audit History - Foxhound");

export async function loader({ context }: Route.LoaderArgs) {
  const { db, accountId } = accountScope(context);

  const [runs, settings] = await Promise.all([
    listAuditRuns(db, accountId, 10),
    readAccountAuditSettings(db, accountId),
  ]);

  return {
    runs: runs.map((row) => {
      // The stored-run page's mapping, so figures match /audit/results/:id. Null where a scope was not read.
      const run = toStoredAuditRun(row);
      return {
        id: run.id,
        runAt: run.runAt,
        // Null when the run stored none.
        currency: row.currency,
        perCurrency: row.moneyByCurrency !== null,
        failedInvoices: run.failedInvoices?.totals ?? null,
        failedOneTimePayments: run.failedOneTimePayments?.totals ?? null,
        // False on a run stored before the audit read them: "Not measured", never "Not read".
        oneTimePaymentsMeasured: run.oneTimePaymentsMeasured,
        openDisputes: run.disputes?.open.totals ?? null,
        mrr: run.health?.mrr ?? null,
        summary: run.summary,
      };
    }),
    settings,
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env, db, accountId } = accountScope(context);
  const form = await readForm(request, BODY_MAX_BYTES);

  // On the account's own Stripe connection, never through Stripe Connect.
  if (form.get("intent") === RUN_AUDIT_INTENT) return runAuditPost(env, db, accountId, request);

  // A failed write throws, so it is caught, logged and shown as a failed save.
  try {
    const result = await applyAuditSettings(db, accountId, {
      lookbackDays: form.get("audit_lookback_days"),
      autoRun: form.get("audit_auto_run"),
    });
    // applyAuditSettings writes or throws; a refusal, if ever, is a failed save.
    if (!result.ok) throw new Error(`audit settings refused: ${result.error}`);
    return data({ ok: true as const, ...result.state });
  } catch (err) {
    console.error("audit dashboard settings write failed:", scrubText(errorMessage(err)));
    return data({ ok: false as const }, { status: 500 });
  }
}

interface TrendLine {
  currency: string;
  currentCents: number;
  previousCents: number;
  comparison: DeltaValue;
}

/** One run's side of a money row; `totals` is null when the scope was not read. */
interface TrendSide {
  totals: readonly { currency: string; cents: number }[] | null;
  currency: string | null;
  perCurrency: boolean;
  /** False when the run was stored before the audit measured this figure. */
  measured?: boolean;
}

/**
 * One line per currency, each against the same currency on the last run; a currency missing from one side is zero there.
 * Null when either side is unread or predates money_by_currency: its one figure may have mixed currencies.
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
  // No money on either run: one zero line.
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

/** A zero that means unknown is forbidden: "Not read" or "Not measured" instead. */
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

/** With no like-for-like comparison, both runs' figures and no move. */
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

function AuditSettingsForm({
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

  // Controls are never disabled during a save: disabling the focused one throws focus to the body. A change made
  // mid-save is queued (useSaveQueue), so saves cannot land out of order. In the demo the form refuses the submit.
  const queueSave = useSaveQueue(() => formRef.current?.requestSubmit(), saving);
  const save = () => {
    if (demo.readOnly) formRef.current?.requestSubmit();
    else queueSave();
  };

  return (
    <DemoForm keepScroll method="post" ref={formRef}>
      <div aria-busy={saving || undefined}>
        <div className="fh-auditd-lookback">
          {/* Repeats the legend's words, so hidden from screen readers. */}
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
          {/* Unchecked posts nothing, which reads as off. */}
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

      {/* Saves as each control changes, so no button. */}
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
    navigation.state === "submitting" &&
    navigation.formMethod?.toUpperCase() === "POST" &&
    navigation.formData?.get("intent") !== RUN_AUDIT_INTENT;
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

export default function AuditDashboard({ loaderData, actionData }: Route.ComponentProps) {
  const { runs, settings } = loaderData;
  // A Run audit result carries `run`; anything else is the settings save.
  const runAlert = <RunAuditAlert actionData={actionData} />;
  const result = (actionData && "run" in actionData ? undefined : actionData) as SaveResult;

  if (runs.length === 0) {
    return (
      <ConsolePage>
        {runAlert}
        <div className="fh-mb-6">
          <Empty
            kind="nothing-yet"
            titleAs="h1"
            title="No Audit Runs Yet"
            action={<RunAuditButton>Run first audit</RunAuditButton>}
          />
        </div>
        <SettingsPanel settings={settings} result={result} />
      </ConsolePage>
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
    <ConsolePage title="Audit History" actions={<RunAuditButton>Run new audit</RunAuditButton>}>
      {runAlert}
      <AuditSummary summary={last.summary} />

      {previous ? (
        <div className="fh-mb-5-5">
          <Panel title="Since Last Run">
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
    </ConsolePage>
  );
}
