import { describe, expect, it, vi } from "vitest";

// The module opens its channel only where there is a window.
const location = { reload: vi.fn(), assign: vi.fn() };
vi.stubGlobal("window", { location, alert: vi.fn() });
const { businessSwitcher } = await import("~/components/nav/account-switcher");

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

describe("a switch in one tab", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("reloads this tab when another tab switches", async () => {
    const otherTab = new BroadcastChannel("fh-account-switch");
    otherTab.postMessage("acct_2");
    await settle();
    otherTab.close();
    expect(location.reload).toHaveBeenCalledTimes(1);
  });

  it("tells the other tabs, then lands on the page the answer names", async () => {
    const otherTab = new BroadcastChannel("fh-account-switch");
    const heard = vi.fn();
    otherTab.addEventListener("message", (e) => heard(e.data));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("/app")),
    );
    const links = businessSwitcher(
      [
        { id: "acct_1", name: "One", stripeUserId: null },
        { id: "acct_2", name: "Two", stripeUserId: null },
      ],
      "acct_1",
    )!.groups[0]!.links;
    (links[1] as { onClick: () => void }).onClick();
    await settle();
    otherTab.close();
    expect(heard).toHaveBeenCalledWith("acct_2");
    expect(location.assign).toHaveBeenCalledWith("/app");
    // Its own message does not reload the tab that switched.
    expect(location.reload).not.toHaveBeenCalled();
  });
});
