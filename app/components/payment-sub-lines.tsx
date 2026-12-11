import { KIND_INVOICE, NO_CUSTOMER_EMAIL, paymentKindLabel } from "~/lib/recovery/payment-kind";

/** The small lines under a payment's customer: the email (or that there is none), the kind of
 *  payment when it is not a subscription invoice, and the plan. */
export function PaymentSubLines({
  payment: p,
  spaced = false,
}: {
  payment: {
    customerEmail: string;
    customerName: string | null;
    kind: string;
    planName: string | null;
  };
  /** Adds the gap the payments list puts above each line. */
  spaced?: boolean;
}) {
  const line = `${spaced ? "fh-mt-1 " : ""}fh-line fh-tiny fh-regular fh-quiet`;
  const email =
    p.customerEmail === "" ? NO_CUSTOMER_EMAIL : p.customerName ? p.customerEmail : null;
  return (
    <>
      {email ? <span className={`${line} fh-break`}>{email}</span> : null}
      {p.kind !== KIND_INVOICE ? <span className={line}>{paymentKindLabel(p.kind)}</span> : null}
      {p.planName ? <span className={line}>{p.planName}</span> : null}
    </>
  );
}
