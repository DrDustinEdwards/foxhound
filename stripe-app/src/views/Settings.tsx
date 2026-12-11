import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Box, Link, SettingsView } from "@stripe/ui-extension-sdk/ui";

import { LinkGate } from "../components/LinkPanel";
import { accountPage } from "../lib/foxhound";

/** Foxhound's own settings pages, where each of these is changed. The app shows the way there; it changes none. */
export const SETTINGS_PAGES = [
  { label: "Recovery emails", path: "/settings/email" },
  { label: "Dispute responses", path: "/settings/disputes" },
  { label: "Notifications", path: "/settings/notifications" },
  { label: "Team", path: "/settings/team" },
  { label: "Stripe connections", path: "/settings/stripe" },
] as const;

/** settings: which Foxhound account this Stripe account is linked to, the way to link it, and where each setting
 *  lives in Foxhound. */
const Settings = (context: ExtensionContextValue) => (
  <SettingsView>
    <LinkGate
      context={context}
      linked={(status) => (
        <Box css={{ stack: "y", rowGap: "medium" }}>
          <Box>
            {status.accountName
              ? `Linked to the Foxhound account “${status.accountName}”.`
              : "Linked to your Foxhound account."}{" "}
            Change how Foxhound works in Foxhound itself:
          </Box>
          <Box css={{ stack: "y", rowGap: "small" }}>
            {SETTINGS_PAGES.map((page) => (
              <Link
                key={page.path}
                href={accountPage(status.accountId, page.path)}
                target="_blank"
                external
              >
                {page.label}
              </Link>
            ))}
          </Box>
        </Box>
      )}
    />
  </SettingsView>
);

export default Settings;
