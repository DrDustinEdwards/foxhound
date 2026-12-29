import type { DeclineCodeContent } from "./content";

export const OTHER_DECLINE_CONTENT: Record<string, DeclineCodeContent> = {
  card_velocity_exceeded: {
    metaDescription:
      "card_velocity_exceeded means the card hit a balance, credit, or transaction limit. Retry later, or ask your customer to call the bank or use another card.",
    guide: "stripe-card-velocity-exceeded",
    meaning:
      "`card_velocity_exceeded` means the customer went over a limit on the card. The limit can be the balance or the credit limit. It can also be the transaction amount limit. Stripe says the customer needs to contact the card issuer for more information.",
    whyItHappens:
      "A renewal charges on a fixed date. The card may not have room that day. A customer near the credit limit can get this decline on a valid card. Several recurring charges on the same card at once can also cause it. A large charge such as an annual plan is more likely to exceed a transaction amount limit than a small monthly charge.",
    howToFix:
      "Sometimes. Stripe does not list this code as a hard decline. Smart Retries retries it up to 8 times within 2 weeks on the default setting. A retry can work if the customer pays down the balance. A retry cannot work if the charge is bigger than the card allows. Ask the customer to contact the bank about the limit or to use a different card if the retries do not recover the payment. Link the customer to your payment update page.",
    faqs: [
      {
        question: "Does Foxhound Have Special Handling Built for `card_velocity_exceeded`?",
        answer:
          "No. The classifier does not name this code and Foxhound treats it as unknown. It runs no automatic retry and sends a card update email.",
      },
      {
        question: 'What Does "Velocity Exceeded" Actually Mean?',
        answer:
          "Stripe uses it when a card exceeds its balance or its credit limit. It also covers a charge over the transaction amount limit. It covers more than too many transactions.",
      },
      {
        question: "Is This Decline Retryable at All?",
        answer:
          "Stripe does not list it as a hard decline. A retry can work once the customer pays down the balance. Foxhound does not retry this code and sends a card update email.",
      },
      {
        question: "Who Can Raise the Limit?",
        answer:
          "Only the card issuer. Stripe says the customer needs to contact the card issuer for more information.",
      },
      {
        question: "Should I Worry That an Unclassified Code Gets Less Careful Treatment?",
        answer:
          "No. Foxhound does not retry a code it does not recognize. That is the more cautious path. No custom retry rule exists yet for this code.",
      },
    ],
  },

  incorrect_cvc: {
    metaDescription:
      "incorrect_cvc means the security code does not match the bank's records, so a retry fails the same way. Ask your customer to confirm the card details.",
    guide: "stripe-incorrect-cvc",
    meaning:
      '`incorrect_cvc` means the CVC or CVV security code submitted with the charge does not match the code the issuing bank has on file. Stripe defines it as "The CVC number is incorrect." The card is fine. The account is in good standing.',
    whyItHappens:
      "The issuing bank checks the security code when the customer enters a card. The charge fails if the code does not match. Visa and Mastercard typically use three digits on the back. American Express uses four digits on the front. On subscriptions this usually happens after a customer updates the card and mistypes the code.",
    howToFix:
      "No. The same wrong CVC produces the same decline every time. The issuing bank will not authorize a charge with a code that does not match its records. Ask the customer to confirm the card details.",
    faqs: [
      {
        question: "Does `incorrect_cvc` Mean the Card Is Stolen or Blocked?",
        answer:
          "No. The security code sent with the charge did not match the records at the issuing bank. The card and the account are otherwise unaffected.",
      },
      {
        question:
          "Will Retrying the Same Charge Eventually Get an `incorrect_cvc` Decline to Succeed?",
        answer:
          "No. The same wrong CVC produces the same decline every time. Only a corrected code changes the outcome.",
      },
      {
        question: "Does Foxhound Automatically Email the Customer for This Code Today?",
        answer:
          "Yes. Foxhound has no named rule for `incorrect_cvc` and treats it as unknown. It runs no automatic retry and sends a card update email.",
      },
      {
        question: "What Should a Customer Do If They See This Decline on Their Subscription?",
        answer:
          "The customer should go to the payment update page and re-enter the card security code carefully. Waiting for an automatic retry does not help.",
      },
      {
        question: "What Is the Most Common Cause of `incorrect_cvc`?",
        answer:
          "A typo. The customer updates the payment details and mistypes the three or four digit code.",
      },
    ],
  },

  invalid_cvc: {
    metaDescription:
      "invalid_cvc means the security code on the card did not check out. Waiting will not fix it, so ask your customer to enter the card details again.",
    meaning:
      '`invalid_cvc` means the security code on the card did not check out. Stripe defines it as "The CVC number is incorrect." Stripe applies this code and `incorrect_cvc` in slightly different contexts. For recovery they mean the same thing. The code the customer entered did not check out.',
    whyItHappens:
      "This usually happens around a payment details update. The customer re-enters a card after a failed payment or switches to a different card. The security code gets typed wrong. The account and the card are still in good standing.",
    howToFix:
      "No. The same wrong code fails every time. No waiting period changes that. Only the correct code from the customer changes the result. Keep the message plain and ask the customer to confirm the card details.",
    faqs: [
      {
        question:
          "Is `invalid_cvc` Different From `incorrect_cvc` in a Way That Changes How a Merchant Should Respond?",
        answer:
          "Not in practice. Stripe uses the two codes in slightly different situations. Both need a corrected code from the customer.",
      },
      {
        question: "Can the Bank Clear an `invalid_cvc` Decline on Its Own Over Time?",
        answer: "No. Time does not change this. A wrong code stays wrong.",
      },
      {
        question: "Does Foxhound Email the Customer About `invalid_cvc`?",
        answer:
          "Yes. Foxhound has no named rule for this code and treats it as unknown. It runs no automatic retry and sends a card update email.",
      },
      {
        question: "What Is the Fastest Fix a Merchant Can Suggest to a Customer?",
        answer:
          "Send a direct link to update payment details. Ask the customer to re-enter the card and the security code. An automatic retry cannot succeed against a mismatched CVC.",
      },
      {
        question: "Should a Merchant Be Worried This Decline Signals Fraud?",
        answer:
          "No. A mismatched security code is most often a typing slip during a routine update. On its own it is not evidence of fraud.",
      },
    ],
  },

  incorrect_number: {
    metaDescription:
      "incorrect_number means the card number is wrong, almost always a typo. Retries fail the same way, so ask your customer to enter the number again.",
    meaning:
      '`incorrect_number` means the card number submitted with the charge does not pass validation or does not match a real card. Stripe defines it as "The card number is incorrect." The cause is almost always a typo.',
    whyItHappens:
      "This decline clusters around manual entry. A new customer types the card number at signup. An existing customer updates the payment method after a failure. A long card number is easy to mistype on a mobile keyboard. The decline says nothing about the actual card or account.",
    howToFix:
      "No. Every attempt with the same wrong digits produces the same decline. The customer must re-enter the number correctly. A short plain message that asks the customer to confirm the payment details tends to get faster action than waiting.",
    faqs: [
      {
        question: "Does `incorrect_number` Mean the Bank Declined the Card for a Real Reason?",
        answer:
          "No. The number typically does not get far enough for a bank decision. It fails the Stripe check because the digits do not form a valid card number.",
      },
      {
        question: "Will Retrying the Charge With the Same Card Number Eventually Succeed?",
        answer:
          "No. The wrong number stays wrong on every attempt. Only a corrected number changes the result.",
      },
      {
        question: "Does Foxhound Handle `incorrect_number` With an Immediate No-Retry Email Today?",
        answer:
          "Yes. Foxhound has no named rule for this code and treats it as unknown. It runs no automatic retry and sends a card update email.",
      },
      {
        question: "What Should a Merchant Tell a Customer Who Hits This Decline?",
        answer:
          "Ask the customer to re-enter the card number carefully on the payment update page. That resolves it faster than an automatic retry can.",
      },
      {
        question: "Is `incorrect_number` More Common on Any Particular Device or Entry Method?",
        answer:
          "It clusters around manual entry. A long card number is easy to mistype or misread on a mobile keyboard.",
      },
    ],
  },

  invalid_number: {
    metaDescription:
      "invalid_number means the card number failed Stripe's format check. Retries will fail, so send your customer to your payment update page to re-enter it.",
    meaning:
      '`invalid_number` means the card number submitted with the charge failed basic format or checksum validation. Stripe defines it as "The card number is incorrect." In practice it means the same as `incorrect_number`. Stripe may show one or the other depending on where validation rejects the number.',
    whyItHappens:
      "This decline clusters around manual card entry. That includes signup and a payment method update after a failed charge. A mistyped, extra, or missing digit makes the number fail the Stripe format check. The number fails before the transaction reaches the issuing bank.",
    howToFix:
      "No. The same malformed number fails every time. The customer must submit a correct number. Send the customer to the payment update page to re-enter the card number.",
    faqs: [
      {
        question: "Is `invalid_number` the Same Problem as `incorrect_number`?",
        answer:
          "For recovery, yes. Stripe applies them in slightly different situations. In both cases the customer needs to re-enter a correct card number.",
      },
      {
        question: "Can Waiting for a Retry Fix This Decline?",
        answer: "No. A malformed card number stays malformed on every attempt.",
      },
      {
        question: "Does Foxhound Email the Customer About `invalid_number`?",
        answer:
          "Yes. Foxhound has no named rule for this code today and treats it as unknown. It runs no automatic retry and sends a card update email.",
      },
      {
        question: "What Is the Most Reliable Way to Resolve `invalid_number` for a Customer?",
        answer:
          "Send the customer to the payment update page to re-enter the card number. That is the only action that changes the outcome.",
      },
      {
        question: "Should a Merchant Treat `invalid_number` as a Sign of Fraud or a Stolen Card?",
        answer:
          "Generally no. This decline usually reflects a formatting or entry error at submission. It is not evidence of a compromised card.",
      },
    ],
  },

  no_action_taken: {
    metaDescription:
      "no_action_taken means the bank declined the card and gave no reason. Ask your customer to call the bank or use a different card instead of retrying.",
    meaning:
      "`no_action_taken` means the bank declined the card and gave no reason. Stripe defines it as a card declined for an unknown reason. Stripe says the customer needs to contact the card issuer for more information.",
    whyItHappens:
      "Only the bank knows why. The code does not say whether the cause is the balance, a limit, or a hold on the account. You cannot see the cause in Stripe.",
    howToFix:
      "No. The customer needs to contact the bank, or use a different card. Tell the customer that the bank gave no reason, and link to your payment update page.",
    faqs: [
      {
        question: "Does `no_action_taken` Mean the Bank Rejected the Payment?",
        answer: "Yes. The bank declined the card. It did not say why.",
      },
      {
        question: "Does Foxhound Retry `no_action_taken`?",
        answer:
          "No. Foxhound treats it as unknown. It runs no automatic retry and sends a card update email.",
      },
      {
        question: "Should I Contact the Customer Right After a `no_action_taken` Decline?",
        answer:
          "Yes. Only the customer can ask the bank for the reason, and a different card can pay right away.",
      },
      {
        question: "How Does `no_action_taken` Differ From `do_not_honor`?",
        answer:
          "Stripe describes both the same way, as a card declined for an unknown reason. Foxhound retries `do_not_honor` and does not retry `no_action_taken`.",
      },
    ],
  },

  currency_not_supported: {
    metaDescription:
      "currency_not_supported means the card can't be charged in your currency. Offer a currency it supports, or ask your customer for a different card.",
    meaning:
      'Stripe declined this payment because the card cannot be charged in the currency of the transaction. Stripe defines it as "the card doesn\'t support the specified currency." Some cards process only specific currencies. Often that is only the home currency of the cardholder. The balance and the standing of the card do not matter.',
    whyItHappens:
      "This happens most often when a business changes its billing currency or expands into a new region. It also happens when the card comes from a country with a different currency than the subscription. A reissued card can support fewer currencies than the original card. The card may be valid and funded.",
    howToFix:
      "No, not in the same currency. The same charge in the same currency on the same card fails every time. Offer a currency the card supports if your billing system can charge in more than one currency. Otherwise ask the customer for a different card that supports your billing currency. Flag a cluster of this code to a person on your team. A cluster can mean you bill in the wrong currency for a market.",
    faqs: [
      {
        question: "Does `currency_not_supported` Mean the Card Is Out of Money?",
        answer:
          "No. It has nothing to do with balance. The card is not set up to process charges in the currency of the transaction.",
      },
      {
        question: "Will Retrying the Same Charge Eventually Work?",
        answer:
          "No, not in the same currency. Time and repeated attempts do not change the mismatch.",
      },
      {
        question: "What Is the Fix?",
        answer:
          "Bill the customer in a currency the card supports if your system can charge in more than one currency. Otherwise ask for a different card that supports your billing currency.",
      },
      {
        question: "Does Foxhound Retry This Code Automatically Today?",
        answer:
          "No. Foxhound has no named rule for `currency_not_supported` and runs no automatic retry. It sends a card update email. That email is a rough fit for a currency mismatch. It still gets someone to look at the account.",
      },
      {
        question: "Should I Be Concerned If I See a Cluster of This Code Across Many Customers?",
        answer:
          "It is worth a look. A cluster can point to a currency support issue in one market or to a recent pattern of reissued cards among your customers.",
      },
    ],
  },

  call_issuer: {
    metaDescription:
      "call_issuer means your customer has to call their bank before the charge can go through. A new card may hit the same hold, so ask them to call first.",
    guide: "stripe-call-issuer",
    meaning:
      'Stripe declined this payment and the cardholder must call the bank before the charge can go through. Stripe defines the code as "the card was declined for an unknown reason." In practice the issuing bank usually wants to speak with the cardholder first. The cause is often a security hold or a verification step. You cannot see what triggered the hold and cannot resolve it yourself.',
    whyItHappens:
      "On recurring billing `call_issuer` can appear when security checks at the bank flag the transaction for extra verification. It can appear after a card is reissued and needs a confirmation call. The bank may also hold the account for reasons unrelated to you. Typically only the cardholder can clear it by phone with the bank.",
    howToFix:
      "Sometimes. A retry can work only after the cardholder contacts the bank. A retry with no change will most likely hit the same hold. Tell the customer clearly that the bank has asked for a call. A message to update the card is the wrong message here because the same bank can place the same hold on a new card. The charge or a retry should go through normally after the call.",
    faqs: [
      {
        question: "What Does the Customer Actually Need to Do?",
        answer:
          "Call the bank. The issuer has placed a hold. The cardholder typically must verify something with the issuer before the charge will go through.",
      },
      {
        question: 'Will a Generic "Update Your Card" Email Fix This?',
        answer:
          "Usually not. The same kind of hold can reappear on a new card if the customer does not call the bank. The issue is a verification hold at the bank and not the card number.",
      },
      {
        question: "Does Foxhound Know to Send a Different Message for This Code?",
        answer:
          "Not yet. Foxhound has no named rule for `call_issuer` and runs no automatic retry. It sends the standard card update email without a request to call the bank.",
      },
      {
        question: "Can a Scheduled Retry Succeed for This Code?",
        answer:
          "Yes. A later retry on the same card can succeed once the customer has called the bank and the hold is cleared. No new payment method is needed.",
      },
      {
        question: "Is This a Sign of Fraud on the Account?",
        answer:
          "Not necessarily. It is often a routine security or verification hold from the issuing bank. It does not indicate wrongdoing by the cardholder or by you.",
      },
    ],
  },

  duplicate_transaction: {
    metaDescription:
      "duplicate_transaction means the same amount and card were just submitted. Check your integration, then retry once after the detection window passes.",
    meaning:
      'Stripe declined this payment because it looks like a duplicate. Stripe defines it as "a transaction with identical amount and card information was submitted very recently." Card networks and issuing banks use duplicate detection to prevent accidental double charges. The cause is most often in your integration and not the card.',
    whyItHappens:
      "For recurring billing `duplicate_transaction` usually points to the billing integration. A webhook can fire more than once for the same invoice and trigger two charge attempts. An automated retry can overlap with a manual retry from a support agent. Two processes can try to collect on the same invoice at the same time. The customer card is very likely fine.",
    howToFix:
      "Sometimes. An immediate retry of the same charge will likely trigger the same duplicate check. Check your own integration first and find out why two attempts happened. One cleanly spaced retry after the duplicate detection window has passed will usually succeed. The card and the amount were not the problem.",
    faqs: [
      {
        question: "Is `duplicate_transaction` Usually the Fault of the Customer?",
        answer:
          "No. It almost always reflects two nearly identical charge attempts sent close together from the merchant side.",
      },
      {
        question: "Should I Retry Immediately?",
        answer:
          "Not right away. An immediate retry with the same amount and card can trigger the same duplicate check. Space the retry out and find out why two attempts happened.",
      },
      {
        question: "What Should I Check in My Own Systems?",
        answer:
          "Look for a webhook that fires more than once for the same invoice. Look for automated and manual retries that overlap. Look for two processes that try to collect on the same invoice at once.",
      },
      {
        question: "Does Foxhound Handle This Differently From Other Unclassified Codes?",
        answer:
          "No. Foxhound treats it as unknown like every other unrecognized code and runs no automatic retry. The email fallback is an imperfect fit because the card was not the problem. Review this code by hand if it recurs.",
      },
      {
        question: "If I See This Code Repeatedly, What Does That Mean?",
        answer:
          "It is a strong signal to audit your billing integration for overlapping retries or duplicate webhooks. It does not mean something is wrong with the cards.",
      },
    ],
  },
};
