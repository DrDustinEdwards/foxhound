// Fill-in dunning sequences for the public tool. Copy is chosen in the browser from the decline
// category and a tone. It does not call the recovery email model (app/lib/recovery/email-generation.ts)
// or the home page sample generator, and it does not send mail.
// What each category may promise matches the recovery engine: soft and network declines can be
// retried, expired cards cannot, fraud is never retried, a revoked authorization is one note
// rather than a chase, and an unclassified decline is not retried.

import type { DeclineCategory } from "~/lib/constants";

export const DUNNING_TONES = [
  { id: "friendly", label: "Friendly" },
  { id: "direct", label: "Direct" },
  { id: "formal", label: "Formal" },
] as const;

export type DunningTone = (typeof DUNNING_TONES)[number]["id"];

export const CARD_UPDATE_LINK = "[card update link]";

export interface DunningEmail {
  label: string;
  subject: string;
  /** Subject line plus body, ready to copy. */
  text: string;
}

export interface DunningSequence {
  tone: DunningTone;
  category: DeclineCategory;
  /** What this category's sequence is allowed to say. */
  intro: string;
  emails: DunningEmail[];
}

interface Step {
  label: string;
  subject: Record<DunningTone, string>;
  paragraphs: Record<DunningTone, string[]>;
}

const LINK = CARD_UPDATE_LINK;

function step(
  label: string,
  subject: Record<DunningTone, string>,
  paragraphs: Record<DunningTone, string[]>,
): Step {
  return { label, subject, paragraphs };
}

const SOFT: Step[] = [
  step(
    "Email 1",
    {
      friendly: "Your payment did not go through",
      direct: "Payment failed",
      formal: "Notice from {company}: a payment did not go through",
    },
    {
      friendly: [
        "Your latest payment did not go through. That often means a temporary hold at the bank, and we will try the card again.",
        `If you would rather sort it out now, you can update the card here: ${LINK}`,
      ],
      direct: [
        "Your payment did not go through. We will try the card again.",
        `Update the card here if you want this settled today: ${LINK}`,
      ],
      formal: [
        "We are writing because a recent payment did not go through. We will submit the card again.",
        `You may also update the payment method here: ${LINK}`,
      ],
    },
  ),
  step(
    "Email 2",
    {
      friendly: "Following up on your payment",
      direct: "Your payment is still open",
      formal: "Second notice from {company} about your payment",
    },
    {
      friendly: [
        "The payment is still open. Another try is coming, and updating the card is the surest way to keep things running.",
        `Here is the link again: ${LINK}`,
      ],
      direct: [
        `The payment is still open. Another try is scheduled. Update the card here: ${LINK}`,
      ],
      formal: [
        "The payment remains outstanding. Another attempt will be made.",
        `The payment method can be updated here: ${LINK}`,
      ],
    },
  ),
  step(
    "Email 3",
    {
      friendly: "Last note on your payment",
      direct: "Final note on your payment",
      formal: "Final notice from {company} about your payment",
    },
    {
      friendly: [
        `This is the last note in this sequence. Please update the card when you can: ${LINK}`,
      ],
      direct: [`Last note. Update the card so the payment can clear: ${LINK}`],
      formal: [
        `This is the final notice in this sequence. Please update the payment method here: ${LINK}`,
      ],
    },
  ),
];

const NETWORK: Step[] = [
  step(
    "Email 1",
    {
      friendly: "We could not reach your bank",
      direct: "Bank connection failed",
      formal: "Notice from {company}: we could not reach your bank",
    },
    {
      friendly: [
        "Your payment did not go through because of a connection problem with the bank, not because of anything you did. We will try again.",
        `A different card is here if you would rather not wait: ${LINK}`,
      ],
      direct: [
        "The payment failed on the way to the bank. We will try again.",
        `Use a different card here if you want: ${LINK}`,
      ],
      formal: [
        "We are writing because a payment could not be completed. The failure was a connection problem with the bank. We will try again.",
        `A different payment method can be added here: ${LINK}`,
      ],
    },
  ),
  step(
    "Email 2",
    {
      friendly: "Still trying to reach your bank",
      direct: "Still unable to reach the bank",
      formal: "Second notice from {company}: the bank could not be reached",
    },
    {
      friendly: [
        "We still have not been able to reach the bank for this payment. We will try again.",
        `You can also add another card here: ${LINK}`,
      ],
      direct: [`The bank still could not be reached. We will try again. Another card: ${LINK}`],
      formal: [
        "A further attempt to reach the bank did not succeed. Another attempt will be made.",
        `A replacement payment method can be added here: ${LINK}`,
      ],
    },
  ),
  step(
    "Email 3",
    {
      friendly: "Last note while we retry",
      direct: "Final note while we retry",
      formal: "Final notice from {company} about the bank connection",
    },
    {
      friendly: [
        `This is the last note in this sequence. We will try once more, or you can add a card here: ${LINK}`,
      ],
      direct: [`Last note. We will try again, or you can add a card here: ${LINK}`],
      formal: [
        `This is the final notice in this sequence. A further attempt will be made, or the payment method can be updated here: ${LINK}`,
      ],
    },
  ),
];

const EXPIRED: Step[] = [
  step(
    "Email 1",
    {
      friendly: "Your card on file has expired",
      direct: "Expired card",
      formal: "Notice from {company}: the card on file has expired",
    },
    {
      friendly: [
        "The card we have on file is expired, so the payment could not be taken. Charging that same card again will not work.",
        `Add a current card here: ${LINK}`,
      ],
      direct: [
        "The card on file is expired. Charging it again will not work.",
        `Add a new card here: ${LINK}`,
      ],
      formal: [
        "We are writing because the card on file has expired, so the payment could not be collected. A further charge to that card will not succeed.",
        `A current card can be added here: ${LINK}`,
      ],
    },
  ),
  step(
    "Email 2",
    {
      friendly: "A current card is still needed",
      direct: "Card still expired",
      formal: "Second notice from {company}: a current card is needed",
    },
    {
      friendly: [
        `The expired card is still the one on file. A new card is what lets the payment go through: ${LINK}`,
      ],
      direct: [`The card is still expired. Replace it here: ${LINK}`],
      formal: [`The expired card remains on file. Please add a current card here: ${LINK}`],
    },
  ),
  step(
    "Email 3",
    {
      friendly: "Last note about the expired card",
      direct: "Final note: card expired",
      formal: "Final notice from {company} about the expired card",
    },
    {
      friendly: [
        `This is the last note in this sequence. The subscription needs a current card: ${LINK}`,
      ],
      direct: [`Last note. Add a current card: ${LINK}`],
      formal: [
        `This is the final notice in this sequence. Please add a current card here: ${LINK}`,
      ],
    },
  ),
];

const FRAUD: Step[] = [
  step(
    "Email 1",
    {
      friendly: "Your bank flagged a payment",
      direct: "Bank flagged the card",
      formal: "Notice from {company}: your bank flagged a payment",
    },
    {
      friendly: [
        "Your bank declined the payment and flagged the card. We will not run that card again, because another try can make the block stick.",
        `You can clear it with your bank, or use a different card here: ${LINK}`,
      ],
      direct: [
        "The bank flagged this card. We will not run that card again.",
        `Use a different card, or sort it out with your bank: ${LINK}`,
      ],
      formal: [
        "We are writing because the bank declined a payment and flagged the card. We will not submit that card again.",
        `The charge can be approved with the bank, or a different card can be added here: ${LINK}`,
      ],
    },
  ),
  step(
    "Email 2",
    {
      friendly: "Still waiting on a different card",
      direct: "Flagged card will not be retried",
      formal: "Second notice from {company} about the flagged card",
    },
    {
      friendly: [
        "We are still not able to take payment, and we will not retry the flagged card.",
        `A different card is here whenever you are ready: ${LINK}`,
      ],
      direct: [`We will not retry the flagged card. Add a different one here: ${LINK}`],
      formal: [
        "The flagged card will not be submitted again.",
        `A different payment method can be added here: ${LINK}`,
      ],
    },
  ),
  step(
    "Email 3",
    {
      friendly: "Last note about the flagged payment",
      direct: "Final note: card was flagged",
      formal: "Final notice from {company} about the flagged payment",
    },
    {
      friendly: [
        `This is the last note in this sequence. A different card, or a word from your bank, is what clears it: ${LINK}`,
      ],
      direct: [`Last note. A different card is required: ${LINK}`],
      formal: [
        `This is the final notice in this sequence. Please add a different card here, or confirm the charge with your bank: ${LINK}`,
      ],
    },
  ),
];

const REVOKED: Step[] = [
  step(
    "Email 1",
    {
      friendly: "We will not charge this card again",
      direct: "Authorization withdrawn",
      formal: "Notice from {company}: we will not charge this card again",
    },
    {
      friendly: [
        "Your bank says the authorization for recurring charges was withdrawn, so we will not charge this card again.",
        `If that is what you wanted, you do not need to do anything. If it was a mistake, you can add a new payment method here: ${LINK}`,
      ],
      direct: [
        "The bank says this authorization was withdrawn. We will not charge this card again.",
        `If that was a mistake, add a new payment method here: ${LINK}`,
      ],
      formal: [
        "We are writing because the bank reports that authorization for recurring charges was withdrawn. We will not charge this card again.",
        `If the withdrawal was intentional, no action is required. If it was not, a new payment method can be added here: ${LINK}`,
      ],
    },
  ),
];

const UNKNOWN: Step[] = [
  step(
    "Email 1",
    {
      friendly: "Your payment was declined",
      direct: "Payment declined",
      formal: "Notice from {company}: a payment was declined",
    },
    {
      friendly: [
        "Your payment was declined, and the bank did not say why. We will not guess by charging the card again.",
        `Updating the payment method is the reliable fix: ${LINK}`,
      ],
      direct: [
        "The payment was declined and the bank gave no reason. We will not guess by charging the card again.",
        `Update the payment method here: ${LINK}`,
      ],
      formal: [
        "We are writing because a payment was declined. The bank did not provide a reason, so we will not guess by charging the card again.",
        `The reliable course is to update the payment method here: ${LINK}`,
      ],
    },
  ),
  step(
    "Email 2",
    {
      friendly: "A new card would clear this",
      direct: "Payment still declined",
      formal: "Second notice from {company} about the declined payment",
    },
    {
      friendly: [`The payment is still open. A new card is the reliable way to clear it: ${LINK}`],
      direct: [`The payment is still declined. Update the card here: ${LINK}`],
      formal: [`The payment remains declined. Please update the payment method here: ${LINK}`],
    },
  ),
  step(
    "Email 3",
    {
      friendly: "Last note on the declined payment",
      direct: "Final note: payment declined",
      formal: "Final notice from {company} about the declined payment",
    },
    {
      friendly: [
        `This is the last note in this sequence. Please update the payment method when you can: ${LINK}`,
      ],
      direct: [`Last note. Update the payment method: ${LINK}`],
      formal: [
        `This is the final notice in this sequence. Please update the payment method here: ${LINK}`,
      ],
    },
  ),
];

const STEPS: Record<DeclineCategory, Step[]> = {
  soft: SOFT,
  network: NETWORK,
  expired: EXPIRED,
  fraud: FRAUD,
  revoked: REVOKED,
  unknown: UNKNOWN,
};

const INTRO: Record<DeclineCategory, string> = {
  soft: "Three emails. A soft decline can be retried, so the notes say you will try the card again and still offer a way to update it.",
  network:
    "Three emails. A network decline is a connection problem, so the notes say you will try again and still offer another card.",
  expired:
    "Three emails. An expired card is not fixed by charging it again, so the notes only ask for a current card.",
  fraud:
    "Three emails. A fraud or security decline is never retried, so the notes say that plainly and point to the bank or a different card.",
  revoked:
    "One email. A revoked authorization means the customer told their bank to stop, so this is a single note with a choice, not a chase.",
  unknown:
    "Three emails. An unclassified decline is not retried, because the bank did not say why. The notes ask for an updated payment method.",
};

function isTone(value: string): value is DunningTone {
  return DUNNING_TONES.some((tone) => tone.id === value);
}

function isCategory(value: string): value is DeclineCategory {
  return Object.prototype.hasOwnProperty.call(STEPS, value);
}

function companyName(company: string): string {
  const trimmed = company.trim().replace(/\s+/g, " ");
  return trimmed.length > 0 ? trimmed : "[Your company]";
}

function emailText(tone: DunningTone, company: string, paragraphs: string[]): string {
  const hello = tone === "friendly" ? "Hi," : "Hello,";
  const close =
    tone === "friendly"
      ? ["Thank you,", company]
      : tone === "formal"
        ? ["Sincerely,", company]
        : [company];
  return [hello, "", ...paragraphs.flatMap((paragraph) => [paragraph, ""]), ...close]
    .join("\n")
    .trimEnd();
}

export function dunningSequence(input: {
  company: string;
  tone: string;
  category: string;
}): DunningSequence {
  const tone = isTone(input.tone) ? input.tone : "friendly";
  const category: DeclineCategory = isCategory(input.category) ? input.category : "soft";
  const company = companyName(input.company);
  const emails = STEPS[category].map((item) => {
    const subject = item.subject[tone].replaceAll("{company}", company);
    const body = emailText(tone, company, item.paragraphs[tone]);
    return { label: item.label, subject, text: `Subject: ${subject}\n\n${body}` };
  });
  return { tone, category, intro: INTRO[category], emails };
}
