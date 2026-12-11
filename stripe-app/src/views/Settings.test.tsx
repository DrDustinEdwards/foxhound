import { getMockContextProps, render } from "@stripe/ui-extension-sdk/testing";
import { Banner, Button, Link, SettingsView } from "@stripe/ui-extension-sdk/ui";

import { bannerWords, linked, mockBackend, settle, unlinked } from "../test-helpers";
import Settings, { SETTINGS_PAGES } from "./Settings";

vi.mock("@stripe/ui-extension-sdk/signature", () => ({
  __esModule: true,
  default: vi.fn(async () => "t=1,v1=sig"),
}));

async function opened(replies: Parameters<typeof mockBackend>[0]) {
  const calls = mockBackend(replies);
  const { wrapper, update } = render(<Settings {...getMockContextProps()} />);
  await settle(update);
  return { wrapper, update, calls };
}

const shown = async (replies: Parameters<typeof mockBackend>[0]) => (await opened(replies)).wrapper;

describe("the settings view", () => {
  it("names the linked account and opens each Foxhound settings page in a new tab", async () => {
    const wrapper = await shown({ status: [{ body: linked }] });
    expect(wrapper.find(SettingsView)).toContainText("Linked to the Foxhound account “Acme”");
    const links = wrapper.findAll(Link);
    expect(links.map((l) => l.props.href)).toEqual(
      // Each goes by way of /open, naming the linked account, so it never opens another account's settings.
      SETTINGS_PAGES.map(
        (p) => `https://foxhoundapp.com/open?account=acc_1&to=${encodeURIComponent(p.path)}`,
      ),
    );
    expect(links.every((l) => l.props.target === "_blank")).toBe(true);
    const unnamed = await shown({ status: [{ body: { ...linked, accountName: null } }] });
    expect(unnamed.find(SettingsView)).toContainText("Linked to your Foxhound account");
  });

  it("offers the link when not linked, and says why when Foxhound cannot answer", async () => {
    const wrapper = await shown({ status: [{ body: unlinked() }] });
    expect(wrapper.findAll(Link).map((l) => l.text)).toEqual(["Sign in to Foxhound"]);

    const failed = await shown({ status: [{ status: 503, body: { error: "not_configured" } }] });
    expect(bannerWords(failed.find(Banner))).toContain("isn't ready");
  });

  it("checks again, and confirms a waiting request, from here too", async () => {
    const { wrapper, update, calls } = await opened({
      status: [{ body: unlinked() }, { body: unlinked("d@example.com") }],
      confirm: [{ body: linked }],
    });
    const press = (label: string) =>
      wrapper
        .findAll(Button)
        .find((b) => b.text.includes(label))!
        .trigger("onPress");
    press("signed in");
    await settle(update);
    press("Confirm");
    await settle(update);
    expect(calls.map((c) => c.path)).toEqual(["status", "status", "confirm"]);
    expect(wrapper.find(SettingsView)).toContainText("Linked to the Foxhound account “Acme”");
  });
});
