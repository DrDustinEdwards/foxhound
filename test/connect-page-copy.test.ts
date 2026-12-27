import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";

import Connect from "~/routes/auth/connect";

type Props = Parameters<typeof Connect>[0];
type Loader = Props["loaderData"];

function renderConnect(page: Partial<Loader>): string {
  const loaderData = {
    hasAccount: true,
    adding: false,
    accountName: "Foxhound Test Merchant (test)",
    email: "reviewer@example.test",
    hasConnection: false,
    isOwner: true,
    testAccount: false,
    places: ["live", "test", "sandbox"],
    hint: null,
    error: null,
    ...page,
  } as Loader;
  const Stub = createRoutesStub([
    {
      path: "/connect",
      Component: () =>
        createElement(Connect, { loaderData, actionData: undefined } as unknown as Props),
    },
  ]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/connect"] }));
}

describe("/connect", () => {
  it("offers live Stripe first with the test places as links under it, and never on a test account", () => {
    const live = renderConnect({ accountName: "Acme" });
    expect(live).toContain('value="live"');
    // Someone signed in as another person, or on another account, sees it before they approve.
    expect(live).toContain("Signed in as reviewer@example.test. Stripe connects to Acme.");

    const test = renderConnect({ testAccount: true });
    expect(test).not.toContain('value="live"');
    expect(test).toContain("Your test account only works with Stripe test data.");
    expect(test).toContain(">Connect Stripe test mode<");
    const member = renderConnect({ isOwner: false });
    expect(member).not.toContain('value="live"');
    expect(member).toContain("Only an owner can connect live Stripe to this business.");
  });

  it("gives each refusal a page of its own with one next step", () => {
    for (const [error, title, to] of [
      ["denied", "Stripe Is Not Connected", "/connect"],
      ["install_expired", "That Approval Expired", "/connect"],
      ["stripe_account_already_connected", "Connected to Another Business", "/connect"],
      ["owner_required", "Ask the Owner to Connect", "/console"],
      ["test_account", "This Is a Test Account", "/connect?add=1"],
      ["has_stripe", "This Business Already Has Stripe", "/connect?add=1"],
      ["anything_else", "Stripe Did Not Connect", "/connect"],
      ["constructor", "Stripe Did Not Connect", "/connect"],
    ]) {
      const html = renderConnect({ error });
      expect(html).toContain(title);
      expect(html.match(/<a [^>]*href="\/[^"]*"/g)).toHaveLength(1);
      expect(html).toContain(`href="${to}"`);
      expect(html).not.toContain("<button");
    }
  });
});
