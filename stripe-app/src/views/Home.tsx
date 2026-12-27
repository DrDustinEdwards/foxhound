import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Box, ContextView } from "@stripe/ui-extension-sdk/ui";

import { LinkGate } from "../components/LinkPanel";
import { Summary } from "../components/Summary";
import { accountPage, BRAND_COLOR } from "../lib/foxhound";
import BrandIcon from "./brand_icon.svg";

/** stripe.dashboard.home.overview: whether this account is linked to Foxhound, the way to link it, and once linked
 *  the console's headline figures and a link to the linked account's console. */
const Home = (context: ExtensionContextValue) => (
  <LinkGate
    context={context}
    frame={(body, status) => (
      <ContextView
        title="Foxhound"
        brandColor={BRAND_COLOR}
        brandIcon={BrandIcon}
        externalLink={
          status
            ? { label: "Open Foxhound", href: accountPage(status.accountId, "/console") }
            : undefined
        }
      >
        {body}
      </ContextView>
    )}
    linked={(status) => (
      <Box css={{ stack: "y", rowGap: "small" }}>
        <Box css={{ font: "heading" }}>Linked</Box>
        <Box>
          {status.accountName
            ? `This Stripe account is linked to the Foxhound account “${status.accountName}”.`
            : "This Stripe account is linked to your Foxhound account."}
        </Box>
        <Summary context={context} accountId={status.accountId} />
      </Box>
    )}
  />
);

export default Home;
