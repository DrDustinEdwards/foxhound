import { getMockContextProps } from "@stripe/ui-extension-sdk/testing";
import { Link, SettingsView } from "@stripe/ui-extension-sdk/ui";

import { shown, linked, signInView, unlinked } from "../test-helpers";
import Settings, { SETTINGS_PAGES } from "./Settings";

describe("the settings view", () => {
  it("names the linked account and opens each Foxhound settings page in a new tab", async () => {
    const { wrapper } = await shown(<Settings {...getMockContextProps()} />, {
      status: [{ body: linked }],
    });
    expect(wrapper.find(SettingsView)).toContainText("Linked to the Foxhound account “Acme”");
    const links = wrapper.findAll(Link);
    expect(links.map((l) => l.props.href)).toEqual(
      // Each goes by way of /open, naming the linked account, so it never opens another account's settings.
      SETTINGS_PAGES.map(
        (p) => `https://foxhoundapp.com/open?account=acc_1&to=${encodeURIComponent(p.path)}`,
      ),
    );
    expect(links.every((l) => l.props.target === "_blank")).toBe(true);
    const unnamed = await shown(<Settings {...getMockContextProps()} />, {
      status: [{ body: { ...linked, accountName: null } }],
    });
    expect(unnamed.wrapper.find(SettingsView)).toContainText("Linked to your Foxhound account");
  });

  it("is Stripe's sign-in view when not linked", async () => {
    const { wrapper } = await shown(<Settings {...getMockContextProps()} />, {
      status: [{ body: unlinked() }],
    });
    expect(signInView(wrapper).props.primaryAction!.label).toBe("Sign in");
  });
});
