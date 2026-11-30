import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";

import { DetailPanel, Disputes } from "../components/DetailPanel";
import { fetchPayment } from "../lib/foxhound";

/** stripe.dashboard.payment.detail: the disputes on this payment in Foxhound, with the way into each. */
const PaymentDetail = (context: ExtensionContextValue) => (
  <DetailPanel context={context} title="Foxhound disputes" load={fetchPayment}>
    {({ disputes }) => <Disputes disputes={disputes} locale={context.userContext.locale} />}
  </DetailPanel>
);

export default PaymentDetail;
