import { describe, expect, it } from "vitest";

import { SETTINGS_NAV_GROUPS } from "~/components/settings-sidebar";
import { isOn } from "~/components/site-header";
import { SETTINGS_HUB_ENTRIES } from "~/routes/app/settings/hub";

import { routeTable } from "./helpers/route-paths";

// The hub and sub-nav are checked against the route table, so no entry 404s.

/** Every settings page path in the route table. */
const REGISTERED = routeTable()
  .filter((r) => r.file?.startsWith("./routes/app/settings/"))
  .map((r) => r.path);

describe("settings navigation", () => {
  it("every hub entry and sub-nav item resolves to a registered route", () => {
    for (const entry of SETTINGS_HUB_ENTRIES) {
      expect(REGISTERED, `${entry.label} points at ${entry.to}`).toContain(entry.to);
    }
    for (const group of SETTINGS_NAV_GROUPS) {
      for (const item of group.items) {
        expect(REGISTERED, `${item.label} points at ${item.to}`).toContain(item.to);
      }
    }
  });

  it("an item matches itself or a child path", () => {
    expect(isOn("/settings/email", "/settings/email")).toBe(true);
    expect(isOn("/settings/email/anything", "/settings/email")).toBe(true);
    expect(isOn("/settings/email/anything", "/settings/email", true)).toBe(false);
    expect(isOn("/settings/emails", "/settings/email")).toBe(false);
    expect(isOn("/settings/team", "/settings/email")).toBe(false);
  });
});
