import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Box, ContextView } from "@stripe/ui-extension-sdk/ui";

import { Fetched } from "../components/Fetched";
import { LinkGate } from "../components/LinkPanel";
import { RecoveryLine } from "../components/RecoveryLine";
import { fetchInvoice } from "../lib/foxhound";
import { BRAND_COLOR } from "./Home";
import BrandIcon from "./brand_icon.svg";

/** stripe.dashboard.invoice.detail: what Foxhound is doing to recover this invoice. */
const InvoiceDetail = (context: ExtensionContextValue) => (
  <ContextView title="Foxhound recovery" brandColor={BRAND_COLOR} brandIcon={BrandIcon}>
    <LinkGate
      context={context}
      linked={() => (
        <Fetched context={context} load={fetchInvoice}>
          {({ recovery }) =>
            recovery ? (
              <RecoveryLine recovery={recovery} locale={context.userContext.locale} />
            ) : (
              <Box>Foxhound hasn&apos;t seen a payment on this invoice fail.</Box>
            )
          }
        </Fetched>
      )}
    />
  </ContextView>
);

export default InvoiceDetail;
