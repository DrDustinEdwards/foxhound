import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Banner, Box, ContextView, Spinner } from "@stripe/ui-extension-sdk/ui";

import { refusalMessage, LinkPanel } from "../components/LinkPanel";
import { Summary } from "../components/Summary";
import { FOXHOUND_ORIGIN } from "../lib/foxhound";
import { useFoxhound } from "../lib/useFoxhound";
import BrandIcon from "./brand_icon.svg";

export const BRAND_COLOR = "#f0b429";

/** stripe.dashboard.home.overview: whether this account is linked to Foxhound, the way to link it, and once linked
 *  the console's headline figures. */
const Home = (context: ExtensionContextValue) => {
  const { state, refresh, confirm, confirming, confirmError } = useFoxhound(context);
  return (
    <ContextView
      title="Foxhound"
      brandColor={BRAND_COLOR}
      brandIcon={BrandIcon}
      externalLink={{ label: "Open Foxhound", href: `${FOXHOUND_ORIGIN}/console` }}
    >
      {state.kind === "loading" ? (
        <Spinner />
      ) : state.kind === "failed" ? (
        <Banner type="critical" title={refusalMessage(state.error)} />
      ) : state.status.linked ? (
        <Box css={{ stack: "y", rowGap: "small" }}>
          <Box css={{ font: "heading" }}>Linked</Box>
          <Box>
            This Stripe account is linked to {state.status.accountName ?? "your Foxhound account"}.
          </Box>
          <Summary context={context} />
        </Box>
      ) : (
        <LinkPanel
          status={state.status}
          onConfirm={() => void confirm()}
          onRefresh={() => void refresh()}
          confirming={confirming}
          confirmError={confirmError}
        />
      )}
    </ContextView>
  );
};

export default Home;
