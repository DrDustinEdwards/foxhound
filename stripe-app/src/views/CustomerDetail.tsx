import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Box, ContextView, Divider } from "@stripe/ui-extension-sdk/ui";

import { Fetched } from "../components/Fetched";
import { LinkGate } from "../components/LinkPanel";
import { DisputeLine, RecoveryLine } from "../components/RecoveryLine";
import { fetchCustomer } from "../lib/foxhound";
import { BRAND_COLOR } from "./Home";
import BrandIcon from "./brand_icon.svg";

/** stripe.dashboard.customer.detail: this customer's failed payments and disputes in Foxhound, newest first. */
const CustomerDetail = (context: ExtensionContextValue) => {
  const locale = context.userContext.locale;
  return (
    <ContextView title="Foxhound" brandColor={BRAND_COLOR} brandIcon={BrandIcon}>
      <LinkGate
        context={context}
        linked={() => (
          <Fetched context={context} load={fetchCustomer}>
            {({ recoveries, disputes }) => (
              <Box css={{ stack: "y", rowGap: "large" }}>
                <Box css={{ stack: "y", rowGap: "medium" }}>
                  <Box css={{ font: "heading" }}>Failed payments</Box>
                  {recoveries.length === 0 ? (
                    <Box css={{ color: "secondary" }}>None.</Box>
                  ) : (
                    recoveries.map((r) => <RecoveryLine key={r.id} recovery={r} locale={locale} />)
                  )}
                </Box>
                <Divider />
                <Box css={{ stack: "y", rowGap: "medium" }}>
                  <Box css={{ font: "heading" }}>Disputes</Box>
                  {disputes.length === 0 ? (
                    <Box css={{ color: "secondary" }}>None.</Box>
                  ) : (
                    disputes.map((d) => <DisputeLine key={d.id} dispute={d} locale={locale} />)
                  )}
                </Box>
              </Box>
            )}
          </Fetched>
        )}
      />
    </ContextView>
  );
};

export default CustomerDetail;
