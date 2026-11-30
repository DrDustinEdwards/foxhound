import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Box, Divider } from "@stripe/ui-extension-sdk/ui";

import { DetailPanel, Disputes, Lines } from "../components/DetailPanel";
import { RecoveryLine } from "../components/RecoveryLine";
import { fetchCustomer } from "../lib/foxhound";

/** stripe.dashboard.customer.detail: this customer's failed payments and disputes in Foxhound, newest first. */
const CustomerDetail = (context: ExtensionContextValue) => {
  const locale = context.userContext.locale;
  return (
    <DetailPanel context={context} title="Foxhound" load={fetchCustomer}>
      {({ recoveries, disputes }) => (
        <Box css={{ stack: "y", rowGap: "large" }}>
          <Lines
            title="Failed payments"
            items={recoveries}
            line={(r) => <RecoveryLine key={r.id} recovery={r} locale={locale} />}
          />
          <Divider />
          <Disputes context={context} disputes={disputes} />
        </Box>
      )}
    </DetailPanel>
  );
};

export default CustomerDetail;
