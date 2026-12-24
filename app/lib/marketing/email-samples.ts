import type { DeclineCategory } from "~/lib/constants";
import { TEAMFLOW_DEMO } from "~/lib/demo/constants";
import { demoEmailCopyFor, type DemoEmailCopy } from "~/lib/demo/email-copy";
import { RECEIPT_SAMPLES } from "~/lib/marketing/receipt-samples";
import { isRetryStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

// The home page's sample emails: for each decline type, the first email of its schedule as the demo account sends it
// (demo/email-copy.ts), for that type's sample payment (receipt-samples.ts). They are the demo's written samples, and
// the page says so; an email Foxhound sends for a merchant is written by AI when it goes out.

export interface EmailSampleCopy extends DemoEmailCopy {
  category: DeclineCategory;
}

export const EMAIL_SAMPLES: EmailSampleCopy[] = RECEIPT_SAMPLES.flatMap((sample) => {
  const first = RECOVERY_SCHEDULES[sample.category].find((step) => !isRetryStep(step.stepType));
  const copy = first
    ? demoEmailCopyFor(sample.category, first.stepType, {
        customerName: "Jordan",
        amountCents: sample.amountCents,
        currency: "usd",
        planName: "Pro",
        merchantName: TEAMFLOW_DEMO.name,
      })
    : null;
  return copy ? [{ category: sample.category, ...copy }] : [];
});
