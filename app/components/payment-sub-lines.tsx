import { NO_CUSTOMER_EMAIL } from "~/lib/recovery/payment-kind";

/** The small lines under a payment's customer: the email (or that there is none), the kind of
 *  payment when it is not a subscription invoice (kindLine), and the plan. */
export function PaymentSubLines({
  payment: p,
  spaced = false,
}: {
  payment: {
    customerEmail: string;
    customerName: string | null;
    kindLine: string | null;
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
      {p.kindLine ? <span className={line}>{p.kindLine}</span> : null}
      {p.planName ? <span className={line}>{p.planName}</span> : null}
    </>
  );
}
