import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Box, Divider } from "@stripe/ui-extension-sdk/ui";

import { DetailPanel, Disputes } from "../components/DetailPanel";
import { RecoveryLine, StepList } from "../components/RecoveryLine";
import { fetchPayment } from "../lib/foxhound";

/** stripe.dashboard.payment.detail: the failed payment Foxhound has for this payment and the disputes on it, with the
 *  way into each. */
const PaymentDetail = (context: ExtensionContextValue) => (
  <DetailPanel context={context} title="Foxhound" load={fetchPayment}>
    {({ recovery, disputes }) => (
      <Box css={{ stack: "y", rowGap: "large" }}>
        {recovery ? (
          <>
            <Box css={{ stack: "y", rowGap: "large" }}>
              <RecoveryLine recovery={recovery} locale={context.userContext.locale} />
              <StepList steps={recovery.steps} />
            </Box>
            <Divider />
          </>
        ) : null}
        <Disputes context={context} disputes={disputes} />
      </Box>
    )}
  </DetailPanel>
);

export default PaymentDetail;
