import type { DeclineCodeContent } from "./content";

export const EXPIRED_DECLINE_CONTENT: Record<string, DeclineCodeContent> = {
  expired_card: {
    metaDescription:
      "expired_card means the card on file is past its expiration date, so retrying it won't work. Ask your customer for the new date or a different card.",
    guide: "stripe-expired-card",
    meaning:
      '`expired_card` means the expiration date on file for the card has passed. Stripe defines it as "The card has expired." The decline is not about fraud or insufficient funds.',
    whyItHappens:
      "Subscription billing charges the same stored card months after the customer entered it. Banks reissue cards with new expiration dates before the old card expires. Sometimes the new card has a new number. The customer may use the new card everywhere else while the old card stays on file with you.",
    howToFix:
      "No. The expiration date is wrong. It does not change between attempts. The same charge gets the same decline every time.\n\nThe card networks run updater services that send new card details to merchants when a card is reissued. Visa Account Updater and Mastercard Automatic Billing Updater are two of them. Coverage is strongest for major Visa and Mastercard cards issued in the US. It is weaker for American Express cards and cards issued outside the US. It is also weaker for smaller regional issuers. Most `expired_card` failures you see come from that gap.\n\nStop retrying and ask the customer to update the card. A message sent close to the expiration date prevents most of these failures. Send it before the next billing cycle runs.",
    faqs: [
      {
        question: "Does `expired_card` Mean the Account Is in Bad Standing?",
        answer:
          "No. It only means the card on file is past its expiration date. The payment history is not affected.",
      },
      {
        question: "Will Stripe Automatically Pick Up a New Card Number?",
        answer:
          "Sometimes. Card network updater services can refresh the card on file. Coverage varies by card brand and issuing country.",
      },
      {
        question:
          "Should a Merchant Keep Retrying an `expired_card` Decline Hoping It Eventually Clears?",
        answer:
          "No. The expiration date does not change between retries. Each retry gets the same decline and delays the fix.",
      },
      {
        question: "What Is the Single Most Effective Fix for `expired_card` Failures?",
        answer:
          "Reach the customer before the charge fails. Send a reminder near the expiration date of the card. The customer can then update the payment method before the next billing cycle.",
      },
      {
        question: "Is `expired_card` More Common With Certain Card Types?",
        answer:
          "It appears more often where account updater coverage is weaker. That covers American Express cards and cards issued outside the US. It also covers smaller regional issuers.",
      },
    ],
  },

  invalid_expiry_month: {
    metaDescription:
      "invalid_expiry_month means the expiration month sent with the card is not valid. Ask your customer to enter the correct month, because retries fail.",
    meaning:
      '`invalid_expiry_month` means the expiration month sent with the card is not valid. The value is not a month between 01 and 12 or it is in the wrong format. Stripe defines it as "The expiration month is invalid." This is usually an entry problem and not proof that the card is bad.',
    whyItHappens:
      "This code tends to appear right after a customer updates payment details. The customer may mistype the month or swap the month and year. A checkout integration may also send the expiration data in the wrong format. Stripe validates the month before the charge reaches the issuing bank.",
    howToFix:
      'No. The same month fails the same way every time. The charge can succeed as soon as a correct month is submitted.\n\nCheck that your checkout and payment update flow send expiration data in the format the Stripe API expects. Check that client-side validation catches an out-of-range month before submission. Ask the customer to re-enter the card details. A specific request works better than a generic "payment failed" message.',
    faqs: [
      {
        question: "Does `invalid_expiry_month` Mean the Card Itself Is Expired?",
        answer:
          "Not necessarily. It usually means the month sent with the charge is not a valid month. A typo or a format problem in a form is the usual cause.",
      },
      {
        question: "Can This Decline Resolve Itself If Foxhound Just Keeps Retrying?",
        answer:
          "No. The same invalid month gets the same rejection on every attempt. The value must be corrected first.",
      },
      {
        question: "What Is the Fastest Way to Fix `invalid_expiry_month` for a Customer?",
        answer:
          "Have the customer re-enter the card details on your payment update page. A fresh submission with a valid month usually clears the problem.",
      },
      {
        question: "Should Merchants Suspect a Checkout Bug When This Code Appears Often?",
        answer:
          "It can be worth checking when the code appears at unusual volume. Confirm that the form sends expiration data in the format the Stripe API expects. A form bug can cause `invalid_expiry_month` for many customers at once.",
      },
      {
        question: "How Is `invalid_expiry_month` Different From `expired_card`?",
        answer:
          "`expired_card` means the stored expiration date is real and has passed. `invalid_expiry_month` means the month value is not a valid month. That points to an entry or format problem.",
      },
    ],
  },

  invalid_expiry_year: {
    metaDescription:
      "invalid_expiry_year means the expiration year sent with the card is past or badly formatted. Ask your customer for the correct year, because retries fail.",
    meaning:
      '`invalid_expiry_year` means the expiration year sent with the card is not valid. The year may be in the past or badly formatted. Stripe defines it as "The expiration year is invalid." This points to a data problem and not to a dead card.',
    whyItHappens:
      'This decline usually shows up right after a customer enters card details again. A customer may update an expiring card or correct a card after a failed charge. A common cause is a mismatch between two-digit and four-digit years. A form field may expect "28" and receive "2028". A customer may also mistype the year.',
    howToFix:
      "No. The same bad year fails on every attempt. Automated retries add delay and no chance of success. The charge can proceed once a correct year is submitted.\n\nConfirm that your integration sends the year to Stripe in the expected format. Client-side validation should reject a year in the past or a year decades in the future. Ask the customer in plain words to re-enter payment details. The customer does not need to know which validation rule failed.",
    faqs: [
      {
        question: "Does `invalid_expiry_year` Mean the Card Has Expired?",
        answer:
          "Not necessarily. It means the year sent with the charge failed validation. A format mismatch or a typo is often the cause.",
      },
      {
        question:
          "Is There Any Benefit to Retrying a Charge That Failed With `invalid_expiry_year`?",
        answer:
          "No. The same invalid year gets the same decline on every attempt. Nothing changes until the value is corrected.",
      },
      {
        question:
          "What Commonly Causes This Specific Decline in a Checkout or Update-Payment Form?",
        answer:
          "A mismatch between two-digit and four-digit years is a frequent cause. Plain typos during a payment update are another.",
      },
      {
        question: "How Should a Merchant Word the Customer-Facing Message for This Decline?",
        answer:
          "Keep it plain and non-technical. Ask the customer to re-enter payment details. Do not describe the validation failure.",
      },
      {
        question: "How Is `invalid_expiry_year` Different From `invalid_expiry_month`?",
        answer:
          "Both are validation failures on the expiration field and not declines from the issuer. One flags a bad month and the other flags a bad year. Either can come from a mistyped or badly formatted expiration date.",
      },
    ],
  },
};
