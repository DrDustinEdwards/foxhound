import type Database from "better-sqlite3";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuditHealthSection, AuditRecoverySection } from "~/components/audit/sections";
import { AuditDisputesSection } from "~/components/audit/disputes-section";
import { runAudit } from "~/lib/audit/engine";
import { type AuditInputs, type AuditOneTimePayment, type ScopeOutcome } from "~/lib/audit/types";
import { buildMonthlyAuditEmail } from "~/lib/audit/monthly-email";
import { toAuditRunView, type AuditRunView } from "~/lib/audit/render";
import { authContext } from "~/lib/auth/context";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { createInMemoryDb } from "./helpers/inmemory-db";

// An account charging in two currencies shows one line per currency, never a sum, on the live page,
// a saved run, the history and the monthly email.

const harness = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const RAN_AT = new Date("2026-10-10T09:00:00.000Z");
const EARLIER = new Date("2026-09-10T09:00:00.000Z");
const ok = <T>(data: T[]): ScopeOutcome<T[]> => ({ ok: true, data });

const invoice = (amount: number, currency: string) =>
  ({ amount_due: amount, currency, created: 1 }) as unknown as Stripe.Invoice;
const subscription = (amount: number, currency: string, customer: string) =>
  ({
    status: "active",
    currency,
    customer,
    default_payment_method: { card: { exp_month: 10, exp_year: 2026 } },
    items: {
      data: [
        { price: { unit_amount: amount, recurring: { interval: "month", interval_count: 1 } } },
      ],
    },
  }) as unknown as Stripe.Subscription;
const dispute = (amount: number, currency: string, status: string) =>
  ({
    amount,
    currency,
    status,
    evidence_details: { submission_count: 0 },
  }) as unknown as Stripe.Dispute;

/** $1,240 and EUR 310 failed; $1,000 and EUR 500 MRR; $200 and EUR 50 in open
 *  disputes, and $300 and EUR 70 lost without a response. USD comes first in
 *  Stripe's rows. `failed` replaces the failed invoices, for an earlier run. */
const twoCurrencies = (
  failed = [invoice(100_000, "usd"), invoice(31_000, "eur"), invoice(24_000, "usd")],
  ranAt = RAN_AT,
) =>
  runAudit({
    stripeAccountId: "acct_stripe_x",
    lookbackDays: 90,
    ranAt,
    reads: {
      uncollectibleInvoices: ok(failed),
      openInvoices: ok<Stripe.Invoice>([]),
      failedOneTimePayments: ok<AuditOneTimePayment>([]),
      subscriptions: ok([
        subscription(100_000, "usd", "cus_1"),
        subscription(50_000, "eur", "cus_2"),
      ]),
      disputes: ok([
        dispute(20_000, "usd", "needs_response"),
        dispute(5_000, "eur", "under_review"),
        dispute(30_000, "usd", "lost"),
        dispute(7_000, "eur", "lost"),
      ]),
      cardUpdaterEvents: ok<Stripe.Event>([]),
    },
  });

function render(element: ReactElement): string {
  const Stub = createRoutesStub([{ path: "/", Component: () => element }]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/"] }));
}

function renderRun(run: AuditRunView): string {
  return [
    render(createElement(AuditRecoverySection, { run, ctaState: "active" })),
    render(createElement(AuditDisputesSection, { run, ctaState: "active" })),
    render(createElement(AuditHealthSection, { run })),
  ].join("\n");
}

/** Each figure's lines, never a sum across currencies, in currency-code order
 *  as the other per-currency totals are (views.server.ts), not in the order
 *  Stripe's rows came. */
function expectPerCurrency(html: string) {
  for (const [usd, eur, mixed] of [
    ["$1,240", "€310", "$1,550"], // failed invoices
    ["$1,000", "€500", "$1,500"], // expiring MRR, and MRR
    ["$12,000", "€6,000", "$18,000"], // ARR
    ["$200", "€50", "$250"], // open disputes
    ["$300", "€70", "$370"], // accepted without fighting
  ] as const) {
    // Each amount is an element of its own, so match it whole.
    expect(html).toContain(`>${usd}<`);
    expect(html).toContain(`>${eur}<`);
    expect(html).not.toContain(`>${mixed}<`);
    expect(html.indexOf(`>${eur}<`)).toBeLessThan(html.indexOf(`>${usd}<`));
  }
}

let sqlite: Database.Database;
const ACCOUNT = "acct_alpha";

function contextFor(accountId: string): unknown {
  return {
    get(key: unknown) {
      if (key === cloudflareContext) return { env: {} as Env, ctx: {} as ExecutionContext };
      if (key === authContext) {
        return {
          userId: "user_1",
          userName: "user_1",
          email: "owner@alpha.test",
          membership: { memberId: "m", accountId, accountName: accountId, role: "owner" },
          memberships: [],
          activeAccountId: accountId,
          isAdmin: false,
          isDemo: false,
          demoSignedIn: false,
        };
      }
      throw new Error("unexpected context key");
    },
  };
}

describe("audit money figures, one line per currency", () => {
  beforeEach(() => {
    const made = createInMemoryDb();
    sqlite = made.sqlite;
    harness.db = made.db;
    sqlite
      .prepare("INSERT INTO accounts (id, name, created_at) VALUES (?, ?, 1000)")
      .run(ACCOUNT, ACCOUNT);
  });

  async function loadRun(id: string): Promise<AuditRunView> {
    const runPage = await import("~/routes/app/audit/run");
    const data = (await runPage.loader({
      context: contextFor(ACCOUNT),
      request: new Request(`https://foxhoundapp.test/audit/results/${id}`),
      params: { id },
    } as never)) as { run: AuditRunView };
    return data.run;
  }

  it("/audit/results shows each currency on its own line", () => {
    expectPerCurrency(renderRun(toAuditRunView(twoCurrencies(), null)));
  });

  it("/audit/results/:id keeps the lines through the save", async () => {
    const { saveAuditRun } = await import("~/lib/audit/persist.server");
    const id = await saveAuditRun({} as Env, twoCurrencies(), {
      accountId: ACCOUNT,
      isAuthenticated: true,
      summary: "s",
      now: RAN_AT,
    });
    expectPerCurrency(renderRun(await loadRun(id)));
  });

  const payment = (amount: number, currency: string): AuditOneTimePayment => ({
    amount,
    currency,
    last_payment_error: { code: "expired_card" },
  });
  /** $1,000 of failed invoices beside the given read of one-time payments. */
  const withOneTime = (
    failedOneTimePayments: AuditInputs["failedOneTimePayments"],
    ranAt = RAN_AT,
  ) =>
    runAudit({
      stripeAccountId: "acct_stripe_x",
      lookbackDays: 90,
      ranAt,
      reads: {
        uncollectibleInvoices: ok([invoice(100_000, "usd")]),
        openInvoices: ok<Stripe.Invoice>([]),
        failedOneTimePayments,
        subscriptions: ok<Stripe.Subscription>([]),
        disputes: ok<Stripe.Dispute>([]),
        cardUpdaterEvents: ok<Stripe.Event>([]),
      },
    });
  const oneTimeRun = (ranAt = RAN_AT) =>
    withOneTime(ok([payment(40_000, "usd"), payment(20_000, "usd"), payment(9_000, "eur")]), ranAt);
  /** The part of the page from the one-time row to the next scope's row. */
  const oneTimeBlock = (html: string) =>
    html.slice(html.indexOf("Failed one-time payments"), html.indexOf("Expiring cards"));

  it("failed one-time payments have their own row beside failed invoices, live and saved", async () => {
    const id = await save(oneTimeRun(), RAN_AT);
    for (const html of [
      renderRun(toAuditRunView(oneTimeRun(), null)),
      renderRun(await loadRun(id)),
    ]) {
      // A decline category with no money has no row.
      expect(html).not.toContain("Network errors");
      const block = oneTimeBlock(html);
      expect(block).toContain(">3 payments<");
      expect(block).toContain(">€90<");
      expect(block).toContain(">$600<");
      expect(block).toContain("Expired cards");
      expect(block).not.toContain(">$1,000<");
      expect(html).toContain(">1 invoice<");
      // The estimate is 30% of both kinds, per currency: $1,600 and EUR 90.
      expect(html).toContain("% of failed invoices and failed one-time payments are recovered.");
      expect(html).toMatch(/Recoverable estimate.*>€27<.*>\$480</s);
    }
  });

  it("the Card Updater line shows only when it has something to report", () => {
    const view = toAuditRunView(withOneTime(ok([])), null);
    const quiet = { eventsInWindow: 0, expiredCardDeclinesInWindow: 0, advisory: null };
    const withUpdater = (cardUpdater: unknown) =>
      renderRun({ ...view, cardUpdater } as AuditRunView);
    expect(withUpdater(quiet)).not.toContain("Card Updater:");
    expect(withUpdater({ ...quiet, eventsInWindow: 2 })).toContain(
      "Card Updater: 2 cards auto-updated",
    );
    expect(withUpdater(null)).toContain("Card Updater: data unavailable");
  });

  it("an unread one-time read says so and leaves the estimate to the invoices, named as such", () => {
    const html = renderRun(toAuditRunView(withOneTime({ ok: false, reason: "x" }), null));
    expect(oneTimeBlock(html)).toContain("Could not be read on this run.");
    expect(oneTimeBlock(html)).not.toMatch(/>\$0<|\d payments?</);
    expect(html).toContain("% of failed invoices are recovered.");
    expect(html).toMatch(/Recoverable estimate.*\$300/s);
  });

  it("a run saved before one-time payments were read says not measured, on its page and in the history", async () => {
    const old = await save(oneTimeRun(EARLIER), EARLIER);
    sqlite
      .prepare(
        "UPDATE audit_runs SET money_by_currency = json_remove(money_by_currency, '$.failedOneTimePayments') WHERE id = ?",
      )
      .run(old);
    const html = renderRun(await loadRun(old));
    expect(oneTimeBlock(html)).toContain("Not measured on this run.");
    expect(oneTimeBlock(html)).not.toMatch(/Could not be read|>\$0<|\d payments?</);
    expect(html).toContain("% of failed invoices are recovered.");
    // With nothing else to show, the panel still names the unmeasured scope rather than "none detected".
    const emptyOld = { ...toAuditRunView(withOneTime(ok([])), null) };
    const bare: AuditRunView = {
      ...emptyOld,
      failedInvoices: { count: 0, totals: [], byCategory: {} },
      failedOneTimePayments: null,
      oneTimePaymentsMeasured: false,
    };
    const bareHtml = renderRun(bare);
    expect(bareHtml).toContain("Not measured on this run.");
    expect(bareHtml.slice(0, bareHtml.indexOf("Business snapshot"))).not.toContain("None detected");

    await save(oneTimeRun(), RAN_AT);
    const history = await renderHistory();
    expect(history).toContain("Failed one-time payments");
    expect(history).toContain(">Not measured<");
    expect(history).toMatch(/Failed one-time payments.*€90.*\$600.*vs.*Not measured/s);
    expect(history).not.toContain("Not read");
  });

  it("the history compares one-time payments run over run once both measured them", async () => {
    await save(withOneTime(ok([payment(30_000, "usd")]), EARLIER), EARLIER);
    await save(withOneTime(ok([payment(60_000, "usd")])), RAN_AT);
    const history = await renderHistory();
    expect(history).toMatch(/Failed one-time payments.*\$600<.*vs.*\$300<.*100%/s);
    expect(history).not.toContain("Not measured");
  });

  it("the monthly audit email gives each currency its own line", () => {
    const { blocks } = buildMonthlyAuditEmail({
      result: twoCurrencies(),
      summary: "s",
      runId: "run_1",
      baseUrl: "https://foxhoundapp.test",
      comparisons: [],
    });
    const lines = blocks.map((b) => ("text" in b ? b.text : ""));
    const after = (first: string) => lines[lines.indexOf(first) + 1];
    expect(after("MRR: €500")).toBe("$1,000");
    expect(after("ARR: €6,000")).toBe("$12,000");
    expect(after("Failed invoices: 3, €310")).toBe("$1,240");
    expect(after("Expiring cards: 2, €500 MRR at risk")).toBe("$1,000 MRR at risk");
    expect(after("Open disputes: 2, €50")).toBe("$200");
    expect(lines.join("\n")).not.toMatch(/\$1,550|\$1,500|\$18,000|\$250/);
  });

  async function save(result: ReturnType<typeof twoCurrencies>, now: Date): Promise<string> {
    const { saveAuditRun } = await import("~/lib/audit/persist.server");
    return saveAuditRun({} as Env, result, {
      accountId: ACCOUNT,
      isAuthenticated: true,
      summary: "s",
      now,
    });
  }

  async function renderHistory(): Promise<string> {
    const page = await import("~/routes/app/audit/dashboard");
    const loaderData = await page.loader({
      context: contextFor(ACCOUNT),
      request: new Request("https://foxhoundapp.test/audit/dashboard"),
      params: {},
    } as never);
    return render(createElement(page.default, { loaderData, actionData: undefined } as never));
  }

  it("/audit/dashboard shows each currency on its own line, compared like with like", async () => {
    // A month earlier: $1,000 and EUR 200 failed.
    await save(twoCurrencies([invoice(100_000, "usd"), invoice(20_000, "eur")], EARLIER), EARLIER);
    await save(twoCurrencies(), RAN_AT);
    const html = await renderHistory();
    for (const cell of [">$1,240<", ">€310<", ">$200<", ">€50<", ">$1,000<", ">€500<", ">€200<"]) {
      expect(html).toContain(cell);
    }
    expect(html).not.toMatch(/>\$1,550<|>\$1,500<|>\$250<|>\$1,200</);
    // Failed invoices: EUR 200 to EUR 310 is up 55% and $1,000 to $1,240 up
    // 24%, each in its own currency. MRR and open disputes did not move.
    expect(html).toMatch(/€310<.*vs.*€200<.*55%.*\$1,240<.*vs.*\$1,000<.*24%/s);
  });
});
