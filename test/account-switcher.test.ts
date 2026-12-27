import { describe, expect, it } from "vitest";

import { businessSwitcher } from "~/components/nav/account-switcher";
import { pageAfterSwitch } from "~/lib/nav/paths";

import { findByFile, ROUTES, routePaths } from "./helpers/route-paths";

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

describe("where a switch lands", () => {
  const after = (path: string) => {
    const { pathname, search } = new URL(path, "https://foxhoundapp.com");
    return pageAfterSwitch({ pathname, search });
  };

  it("leaves every page about one record for a list, and stays on any other page", () => {
    const pages = [...routePaths([findByFile(ROUTES, "./layouts/app-shell.tsx")!])];
    const records = pages.filter((p) => p.endsWith("/:id"));
    expect(records).toHaveLength(5);
    for (const record of records)
      expect(pages, record).toContain(after(record.replace(":id", "a1?tab=2")));
    expect(after("/disputes/a1")).toBe("/disputes/dashboard");
    expect(after("/disputes/dashboard?page=2")).toBe("/disputes/dashboard?page=2");
    expect(after("/recovery/payments?status=open")).toBe("/recovery/payments?status=open");
    expect(after("/console")).toBe("/console");
  });
});
