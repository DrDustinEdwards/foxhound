import { Pill } from "capsomer/react/status";
import { FAILED_PAYMENT_STATUS_LABELS, failedPaymentStatusTone } from "~/lib/recovery/labels";
import { PILL_TONE } from "~/lib/recovery/payment-detail";

/** A failed payment's status as a Capsomer badge in its tone. Its own module, so the pages that show it don't load the dashboard table. */
export function FailedPaymentStatusPill({ status }: { status: string }) {
  return (
    <Pill tone={PILL_TONE[failedPaymentStatusTone(status)]}>
      {FAILED_PAYMENT_STATUS_LABELS[status] ?? status}
    </Pill>
  );
}
