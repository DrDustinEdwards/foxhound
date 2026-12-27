import { describe, expect, it } from "vitest";

import { businessSwitcher } from "~/components/nav/account-switcher";

const rows = (accounts: Parameters<typeof businessSwitcher>[0]) =>
  businessSwitcher(accounts, accounts[0]!.id)!.groups[0]!.links.map((l) => l.label);

describe("the account switcher's rows", () => {
  it("tells accounts with the same name apart, and leaves unique names alone", () => {
    expect(
      rows([
        { id: "a1111111-x", name: "Acme", stripeUserId: "acct_live" },
        { id: "b2222222-x", name: "Sandbox", stripeUserId: "acct_one" },
        { id: "c3333333-x", name: "Sandbox", stripeUserId: null },
        { id: "d4444444-x", name: "Sandbox", stripeUserId: null },
      ]),
    ).toEqual([
      "Acme",
      "Sandbox · acct_one",
      "Sandbox · not connected · c3333333",
      "Sandbox · not connected · d4444444",
      "+ Add a business",
    ]);
  });
});
