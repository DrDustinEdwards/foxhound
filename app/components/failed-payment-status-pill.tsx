import { Pill } from "capsomer/react/status";
import { FAILED_PAYMENT_STATUS_UNRECOVERED } from "~/lib/constants";
import {
  FAILED_PAYMENT_STATUS_LABELS,
  failedPaymentStatusTone,
  NOT_EMAILED_STATUS_LABEL,
} from "~/lib/recovery/labels";
import { PILL_TONE } from "~/lib/recovery/payment-detail";

/** A failed payment's status as a Capsomer badge in its tone. A payment recorded as not recovered that was held back
 *  from emails on purpose (`held`, held-reason.server.ts heldReason) reads "Not emailed" in the neutral tone instead
 *  of "Failed". Its own module, so the pages that show it don't load the dashboard table. */
export function FailedPaymentStatusPill({
  status,
  held = false,
}: {
  status: string;
  held?: boolean;
}) {
  if (held && status === FAILED_PAYMENT_STATUS_UNRECOVERED) {
    return <Pill tone={PILL_TONE.neutral}>{NOT_EMAILED_STATUS_LABEL}</Pill>;
  }
  return (
    <Pill tone={PILL_TONE[failedPaymentStatusTone(status)]}>
      {FAILED_PAYMENT_STATUS_LABELS[status] ?? status}
    </Pill>
  );
}
