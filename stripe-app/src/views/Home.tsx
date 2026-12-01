import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Box, ContextView } from "@stripe/ui-extension-sdk/ui";

import { LinkGate } from "../components/LinkPanel";
import { Summary } from "../components/Summary";
import { FOXHOUND_ORIGIN } from "../lib/foxhound";
import BrandIcon from "./brand_icon.svg";

export const BRAND_COLOR = "#f0b429";

/** stripe.dashboard.home.overview: whether this account is linked to Foxhound, the way to link it, and once linked
 *  the console's headline figures. */
const Home = (context: ExtensionContextValue) => (
  <ContextView
    title="Foxhound"
    brandColor={BRAND_COLOR}
    brandIcon={BrandIcon}
    externalLink={{ label: "Open Foxhound", href: `${FOXHOUND_ORIGIN}/console` }}
  >
    <LinkGate
      context={context}
      linked={(status) => (
        <Box css={{ stack: "y", rowGap: "small" }}>
          <Box css={{ font: "heading" }}>Linked</Box>
          <Box>
            {status.accountName
              ? `This Stripe account is linked to the Foxhound account “${status.accountName}”.`
              : "This Stripe account is linked to your Foxhound account."}
          </Box>
          <Summary context={context} />
        </Box>
      )}
    />
  </ContextView>
);

export default Home;
