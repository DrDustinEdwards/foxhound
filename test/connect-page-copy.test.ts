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
    userName: "Reviewer",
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

describe("/connect: which place to choose", () => {
  it("names the Connect Stripe button only where it is offered", () => {
    const live = renderConnect({});
    expect(live).toContain(">Connect Stripe<");
    expect(live).toContain("not Connect Stripe");

    // A test account is offered test mode and a sandbox alone (the reviewer's G2 view).
    const test = renderConnect({ testAccount: true });
    expect(test).not.toContain(">Connect Stripe<");
    expect(test).toContain(">Connect Stripe test mode<");
    expect(test).not.toContain("Connect Stripe:");
    expect(test).not.toContain("not Connect Stripe");
    expect(test).toContain(
      "Choose where you installed Foxhound in Stripe: test mode or a sandbox.",
    );
  });

  it("does not name it to a member, who is not offered live either", () => {
    const member = renderConnect({ isOwner: false });
    expect(member).not.toContain(">Connect Stripe<");
    expect(member).not.toContain("not Connect Stripe");
  });
});
