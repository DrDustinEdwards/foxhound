// Test helpers: a stand-in for Foxhound's backend, answering each /api/stripe-app/* path in turn.

import { getMockContextProps } from "@stripe/ui-extension-sdk/testing";
import { Button, Link } from "@stripe/ui-extension-sdk/ui";

// Stripe's SDK types its testing matchers on jest.Matchers; vitest's expect gets them here.
declare module "vitest" {
  interface Matchers<R, T> extends jest.Matchers<R, T> {}
}

export type Reply = { status?: number; body: unknown };

/** Mock fetch with one queue of replies per path; returns the calls made, by path. */
export function mockBackend(replies: Record<string, Reply[]>) {
  const calls: { path: string; body: unknown; signature: string | null }[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("/api/stripe-app/")[1];
    const headers = new Headers(init?.headers);
    calls.push({
      path,
      body: JSON.parse(String(init?.body)),
      signature: headers.get("Stripe-Signature"),
    });
    const next = replies[path]?.shift();
    if (!next) throw new Error(`no reply queued for ${path}`);
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  }) as typeof fetch;
  return calls;
}

export const unlinked = (pendingEmail: string | null = null, livemode = true) => ({
  linked: false,
  livemode,
  linkUrl: "https://foxhoundapp.com/connect",
  pendingEmail,
});

export const linked = { linked: true, livemode: true, accountName: "Acme", accountId: "acc_1" };

export const summary = {
  livemode: true,
  recoveredThisMonth: [
    { currency: "usd", cents: 125_000 },
    { currency: "jpy", cents: 5_000 },
  ],
  recoveryRatePct: 42,
  atRisk: [{ currency: "usd", cents: 9_900 }],
  activeSequenceCount: 1,
  openDisputeCount: 3,
  disputesDueSoonCount: 2,
  disputesDueSoonHours: 48,
};

/** Type the link code into the panel's field, as the person does before pressing Confirm. */
/** The approve link the mocked createOAuthState (test-setup.ts) makes for the default mock context: test mode. */
export const APPROVE_URL =
  "https://foxhoundapp.com/stripe-app/authorize?stripe_account=acct_1234&mode=test&state=st_1&code_challenge=ch_1&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fdashboard.stripe.com%2Ftest%2Fapps-oauth%2Ffoxhound";

/** The context the Dashboard hands the app when it brings the person back from foxhoundapp.com. */
export const backFromApproving = (oauthContext: {
  code?: string;
  verifier?: string;
  error?: string;
}) => ({ ...getMockContextProps(), oauthContext });

/** A Banner's words: its title and description are props, not text content. */
export const bannerWords = (node: { props: { title?: unknown; description?: unknown } } | null) =>
  node ? `${String(node.props.title ?? "")} ${String(node.props.description ?? "")}` : "";

/**
 * Lets the view finish a round trip. The SDK's update() waits one setTimeout(0), but React runs effects
 * on its scheduler's own task, which a busy machine can put after that timer; a few rounds always cover it.
 */
export async function settle(update: () => Promise<void>) {
  for (let round = 0; round < 5; round += 1) await update();
}

export const recovery = {
  id: "fp_1",
  invoiceId: "in_1",
  kind: "invoice",
  kindLabel: "Subscription or invoice",
  hasCustomerEmail: true,
  status: "active",
  statusLabel: "Active",
  amountCents: 2_500,
  currency: "usd",
  detectedAt: "2026-11-20T00:00:00.000Z",
  stepsSent: 1,
  stepsTotal: 3,
  nextStepAt: "2026-11-22T00:00:00.000Z",
  recoveredCents: null,
  recoveredAt: null,
  path: "/recovery/payments/fp_1",
  steps: [
    { label: "Card retry", at: "2026-11-20T04:00:00.000Z", outcome: "Declined" },
    { label: "Email", at: "2026-11-21T00:00:00.000Z", outcome: "Opened" },
    { label: "Card retry", at: "2026-11-22T00:00:00.000Z", outcome: "Scheduled" },
  ],
};

export const dispute = {
  id: "d_1",
  state: "pending_review",
  stateLabel: "Pending review",
  amountCents: 9_900,
  currency: "usd",
  reason: "product_not_received",
  evidenceDeadline: "2026-11-23T00:00:00.000Z",
  path: "/disputes/d_1",
};

/** The link whose text includes `label`, or null: a link out of the Dashboard is a Link, so it carries Stripe's external-link icon. */
export function link<N extends { text: string }>(
  wrapper: { findAll: (type: typeof Link) => N[] },
  label: string,
): N | null {
  return wrapper.findAll(Link).find((node) => node.text.includes(label)) ?? null;
}

/** The rendered Button whose text holds the label, or null. */
export function button<N extends { text: string }>(
  wrapper: { findAll: (type: typeof Button) => N[] },
  label: string,
): N | null {
  return wrapper.findAll(Button).find((node) => node.text.includes(label)) ?? null;
}

export const review = {
  dispute,
  narrative: "The customer received the order.",
  fields: [{ label: "Tracking number", value: "1Z999" }],
  files: ["receipt.pdf"],
  approvable: true,
  canApprove: true,
};
