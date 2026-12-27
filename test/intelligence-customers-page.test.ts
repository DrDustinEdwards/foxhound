import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { authContext } from "~/lib/auth/context";
import IntelligenceCustomersPage from "~/routes/app/intelligence/customers";

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => ({}),
}));

// The route must not pass directory emails on to the browser.
const mocks = vi.hoisted(() => ({
  listCustomerTiers: vi.fn(),
  listCustomerDirectory: vi.fn(),
  customersWithActiveRecovery: vi.fn(),
}));

vi.mock("~/lib/intelligence/directory.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/intelligence/directory.server")>()),
  customersWithActiveRecovery: mocks.customersWithActiveRecovery.mockImplementation(
    async () => new Set(["cus_sample_2"]),
  ),
  listCustomerTiers: mocks.listCustomerTiers.mockImplementation(async () => ["growth"]),
  listCustomerDirectory: mocks.listCustomerDirectory.mockImplementation(async () => ({
    customers: [
      {
        stripeCustomerId: "cus_sample_1",
        customerName: "Sample Bakery",
        customerEmail: "owner@example.com",
        currentPlanTier: "growth",
        mrrContributionCents: 4_900,
        currency: "usd",
        healthScore: 55,
        lastSeenAt: new Date(0),
        recoverySignals: {},
        disputeSignals: {},
      },
      {
        stripeCustomerId: "cus_sample_2",
        customerName: "Example Logistics",
        customerEmail: "ops@example.com",
        currentPlanTier: null,
        mrrContributionCents: 0,
        currency: "usd",
        healthScore: 20,
        lastSeenAt: null,
        recoverySignals: { activeRecoveryId: "fp_sample_secret" },
        disputeSignals: { wonCount: 2, lostCount: 1 },
      },
    ],
    totalCount: 2,
    totalMrrCents: 4_900,
    currency: "usd",
    page: 1,
    totalPages: 1,
  })),
}));

const route = await import("~/routes/app/intelligence/customers");

const Page = IntelligenceCustomersPage as unknown as (props: {
  loaderData: Record<string, unknown>;
}) => ReactElement;

const NOW = Date.UTC(2026, 9, 15, 12);

const NO_FILTERS = { search: "", tier: "", healthBand: "", sort: "health_asc" };

const row = (stripeCustomerId: string, over: Record<string, unknown> = {}) => ({
  stripeCustomerId,
  customerName: "Sample Bakery",
  customerEmail: "owner@example.com",
  currentPlanTier: "growth",
  mrrContributionCents: 12_345,
  currency: "usd",
  healthScore: 55,
  lastSeenAt: new Date(NOW),
  hasActiveRecovery: false,
  hasDisputeHistory: false,
  ...over,
});

function render(customers = [row("cus_sample_1")], totalPages = 1, filters = NO_FILTERS): string {
  const loaderData = {
    entitled: true,
    result: {
      customers,
      totalCount: totalPages * 30,
      totalMrrCents: 123_450,
      currency: "usd",
      page: 1,
      totalPages,
    },
    tiers: ["growth", "scale"],
    filters,
    accountName: "Acme",
    nowMs: NOW,
  };
  const Stub = createRoutesStub([
    { path: "/", Component: () => createElement(Page, { loaderData }) },
  ]);
  return renderToStaticMarkup(createElement(Stub));
}

describe("customers page", () => {
  it("names an unnamed customer as '(unnamed)', never by email", () => {
    const html = render([row("cus_sample_2", { customerName: null })]);
    expect(html).toContain("(unnamed)");
    expect(html).not.toContain("owner@example.com");
    expect(html).toContain('href="/intelligence/customers/cus_sample_2"');
  });

  it("keeps the filters when paging", () => {
    const html = render(undefined, 2, { ...NO_FILTERS, tier: "growth", sort: "mrr_desc" });
    const nav = html.match(/<nav class="cap-pagination"[\s\S]*?<\/nav>/)?.[0] ?? "";
    expect(nav).toContain(
      'href="/intelligence/customers?tier=growth&amp;sort=mrr_desc&amp;page=2"',
    );
  });
});

function context() {
  return {
    get(key: unknown) {
      if (key === cloudflareContext) return { env: {}, ctx: {} };
      if (key === authContext)
        return { membership: { accountId: "acct_sample", accountName: "Acme" }, isDemo: false };
      throw new Error("unexpected context key");
    },
  } as never;
}

describe("customers loader", () => {
  it("sends the page's columns, scoped to the signed-in account, and no customer email", async () => {
    const data = (await route.loader({
      context: context(),
      request: new Request("https://x.test/intelligence/customers"),
      params: {},
    } as never)) as { result: { customers: Record<string, unknown>[] } };
    expect(mocks.listCustomerDirectory.mock.calls[0][1]).toBe("acct_sample");
    expect(mocks.listCustomerTiers.mock.calls[0][1]).toBe("acct_sample");
    expect(data.result.customers).toHaveLength(2);
    expect(data.result.customers[0].stripeCustomerId).toBe("cus_sample_1");
    expect(data.result.customers[0]).not.toHaveProperty("customerEmail");
    expect(JSON.stringify(data)).not.toContain("owner@example.com");
    // The badge comes from the live lookup, scoped to the account, not from the signals blob.
    expect(mocks.customersWithActiveRecovery.mock.calls[0][1]).toBe("acct_sample");
    expect(data.result.customers.map((c) => c.hasActiveRecovery)).toEqual([false, true]);
  });
});
