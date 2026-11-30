import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Box } from "@stripe/ui-extension-sdk/ui";

import { DetailPanel } from "../components/DetailPanel";
import { RecoveryLine } from "../components/RecoveryLine";
import { fetchInvoice } from "../lib/foxhound";

/** stripe.dashboard.invoice.detail: what Foxhound is doing to recover this invoice. */
const InvoiceDetail = (context: ExtensionContextValue) => (
  <DetailPanel context={context} title="Foxhound recovery" load={fetchInvoice}>
    {({ recovery }) =>
      recovery ? (
        <RecoveryLine recovery={recovery} locale={context.userContext.locale} />
      ) : (
        <Box>Foxhound hasn&apos;t seen a payment on this invoice fail.</Box>
      )
    }
  </DetailPanel>
);

export default InvoiceDetail;
