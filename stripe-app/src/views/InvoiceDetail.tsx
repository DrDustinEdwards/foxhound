import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Box } from "@stripe/ui-extension-sdk/ui";

import { DetailPanel } from "../components/DetailPanel";
import { RecoveryLine, StepList } from "../components/RecoveryLine";
import { fetchInvoice } from "../lib/foxhound";

/** stripe.dashboard.invoice.detail: what Foxhound is doing to recover this invoice. */
const InvoiceDetail = (context: ExtensionContextValue) => (
  <DetailPanel context={context} title="Foxhound recovery" load={fetchInvoice}>
    {({ recovery }) =>
      recovery ? (
        <Box css={{ stack: "y", rowGap: "large" }}>
          <RecoveryLine recovery={recovery} locale={context.userContext.locale} />
          <StepList steps={recovery.steps} locale={context.userContext.locale} />
        </Box>
      ) : (
        <Box>Foxhound hasn&apos;t seen a payment on this invoice fail.</Box>
      )
    }
  </DetailPanel>
);

export default InvoiceDetail;
