import type { DeclineCodeContent } from "./content";

export const OTHER_DECLINE_CONTENT: Record<string, DeclineCodeContent> = {
  card_velocity_exceeded: {
    guide: "stripe-card-velocity-exceeded",
    meaning:
      "`card_velocity_exceeded` means the customer went over a limit on the card. The limit can be the balance or the credit limit. It can also be the transaction amount limit. Stripe says the customer needs to contact the card issuer for more information. Foxhound has no named rule for this code and treats it as unknown. It runs no automatic retry and sends a card update email.",
    whyItHappens:
      "A renewal charges on a fixed date. The card may not have room that day. A customer near the credit limit can get this decline on a valid card. So can a customer with several recurring charges on the same card at once. A large charge such as an annual plan is more likely to exceed a transaction amount limit than a small monthly charge.",
    howToFix:
      "Sometimes. Stripe does not list this code as a hard decline. Smart Retries retries it up to 8 times within 2 weeks on the default setting. A retry can work if the customer pays down the balance. A retry cannot work if the charge is bigger than the card allows. Ask the customer to contact the bank about the limit or to use a different card if the retries do not recover the payment. Link the customer to your payment update page.",
    faqs: [
      {
        question: "Does Foxhound have special handling built for `card_velocity_exceeded`?",
        answer:
          "No. The classifier does not name this code and Foxhound treats it as unknown. It runs no automatic retry and sends a card update email.",
      },
      {
        question: 'What does "velocity exceeded" actually mean?',
        answer:
          "Stripe uses it when a card exceeds its balance or its credit limit. It also covers a charge over the transaction amount limit. It covers more than too many transactions.",
      },
      {
        question: "Is this decline retryable at all?",
        answer:
          "Stripe does not list it as a hard decline. A retry can work once the customer pays down the balance. Foxhound does not retry this code and sends a card update email.",
      },
      {
        question: "Who can raise the limit?",
        answer:
          "Only the card issuer. Stripe says the customer needs to contact the card issuer for more information.",
      },
      {
        question: "Should I worry that an unclassified code gets less careful treatment?",
        answer:
          "No. Foxhound does not retry a code it does not recognize. That is the more cautious path. No custom retry rule exists yet for this code.",
      },
    ],
  },

  incorrect_cvc: {
    guide: "stripe-incorrect-cvc",
    meaning:
      '`incorrect_cvc` means the CVC or CVV security code submitted with the charge does not match the code the issuing bank has on file. Stripe defines it as "The CVC number is incorrect." The card is fine. The account is in good standing.',
    whyItHappens:
      "Stripe passes the card security code to the issuing bank with each charge. The charge fails if the code does not match. Visa and Mastercard typically use three digits on the back. American Express uses four digits on the front. On subscriptions this usually happens after a customer updates the card and mistypes the code.",
    howToFix:
      "No. The same wrong CVC produces the same decline every time. The issuing bank will not authorize a charge with a code that does not match its records. Foxhound has no named rule for `incorrect_cvc`. It runs no automatic retry and sends a card update email. Ask the customer to confirm the card details.",
    faqs: [
      {
        question: "Does `incorrect_cvc` mean the card is stolen or blocked?",
        answer:
          "No. The security code sent with the charge did not match the issuing bank records. The card and the account are otherwise unaffected.",
      },
      {
        question:
          "Will retrying the same charge eventually get an `incorrect_cvc` decline to succeed?",
        answer:
          "No. The same wrong CVC produces the same decline every time. Only a corrected code changes the outcome.",
      },
      {
        question: "Does Foxhound automatically email the customer for this code today?",
        answer:
          "Yes. Foxhound has no named rule for `incorrect_cvc` and treats it as unknown. It runs no automatic retry and sends a card update email.",
      },
      {
        question: "What should a customer do if they see this decline on their subscription?",
        answer:
          "The customer should go to the payment update page and re-enter the card security code carefully. Waiting for an automatic retry does not help.",
      },
      {
        question: "What is the most common cause of `incorrect_cvc`?",
        answer:
          "A typo. The customer updates the payment details and mistypes the three or four digit code.",
      },
    ],
  },

  invalid_cvc: {
    meaning:
      '`invalid_cvc` means the security code submitted with the charge failed validation at the issuing bank. Stripe defines it as "The CVC number is incorrect." Stripe applies this code and `incorrect_cvc` in slightly different contexts. For recovery they mean the same thing. The code the customer entered did not check out.',
    whyItHappens:
      "This usually happens around a payment details update. The customer re-enters a card after a failed payment or switches to a different card. The security code gets typed wrong. The account and the card standing are not in question.",
    howToFix:
      "No. The same wrong code fails every time. No waiting period changes that. Only the correct code from the customer changes the result. Foxhound has no named rule for `invalid_cvc`. It runs no automatic retry and sends a card update email. Keep the message plain and ask the customer to confirm the card details.",
    faqs: [
      {
        question:
          "Is `invalid_cvc` different from `incorrect_cvc` in a way that changes how a merchant should respond?",
        answer:
          "Not in practice. Stripe uses the two codes in slightly different situations. Both need a corrected code from the customer.",
      },
      {
        question: "Can the bank clear an `invalid_cvc` decline on its own over time?",
        answer: "No. Time does not change this. The code matches the bank records or it does not.",
      },
      {
        question:
          "Does Foxhound currently send an immediate, purpose-built email for `invalid_cvc`?",
        answer:
          "Yes, in effect. Foxhound has no named rule for this code and treats it as unknown. It runs no automatic retry and sends a card update email.",
      },
      {
        question: "What is the fastest fix a merchant can suggest to a customer?",
        answer:
          "Send a direct link to update payment details. Ask the customer to re-enter the card and the security code. An automatic retry cannot succeed against a mismatched CVC.",
      },
      {
        question: "Should a merchant be worried this decline signals fraud?",
        answer:
          "No. A mismatched security code is most often a typing slip during a routine update. On its own it is not evidence of fraud.",
      },
    ],
  },

  incorrect_number: {
    meaning:
      '`incorrect_number` means the card number submitted with the charge does not pass validation or does not match a real card. Stripe defines it as "The card number is incorrect." The cause is almost always a typo.',
    whyItHappens:
      "This decline clusters around manual entry. A new customer types the card number at signup. An existing customer updates the payment method after a failure. A long card number is easy to mistype on a mobile keyboard. The decline says nothing about the actual card or account.",
    howToFix:
      "No. Every attempt with the same wrong digits produces the same decline. The customer must re-enter the number correctly. Foxhound has no named rule for `incorrect_number`. It runs no automatic retry and sends a card update email. A short plain message that asks the customer to confirm the payment details tends to get faster action than waiting.",
    faqs: [
      {
        question: "Does `incorrect_number` mean the bank declined the card for a real reason?",
        answer:
          "No. The number typically does not get far enough for a bank decision. It fails the Stripe check because the digits do not form a valid card number.",
      },
      {
        question: "Will retrying the charge with the same card number eventually succeed?",
        answer:
          "No. The wrong number stays wrong on every attempt. Only a corrected number changes the result.",
      },
      {
        question: "Does Foxhound handle `incorrect_number` with an immediate no-retry email today?",
        answer:
          "Yes. Foxhound has no named rule for this code and treats it as unknown. It runs no automatic retry and sends a card update email.",
      },
      {
        question: "What should a merchant tell a customer who hits this decline?",
        answer:
          "Ask the customer to re-enter the card number carefully on the payment update page. That resolves it faster than an automatic retry can.",
      },
      {
        question: "Is `incorrect_number` more common on any particular device or entry method?",
        answer:
          "It clusters around manual entry. A long card number is easy to mistype or misread on a mobile keyboard.",
      },
    ],
  },

  invalid_number: {
    meaning:
      '`invalid_number` means the card number submitted with the charge failed basic format or checksum validation. Stripe defines it as "The card number is incorrect." In practice it means the same as `incorrect_number`. Stripe may show one or the other depending on where validation rejects the number.',
    whyItHappens:
      "This decline clusters around manual card entry. That includes signup and a payment method update after a failed charge. One mistyped digit can make the number fail the Stripe format check. So can an extra or missing digit. The number fails before the transaction reaches the issuing bank.",
    howToFix:
      "No. The same malformed number fails every time. The customer must submit a correct number. Foxhound has no named rule for `invalid_number`. It runs no automatic retry and sends a card update email. Send the customer to the payment update page to re-enter the card number.",
    faqs: [
      {
        question: "Is `invalid_number` the same problem as `incorrect_number`?",
        answer:
          "For recovery, yes. Stripe applies them in slightly different situations. In both cases the customer needs to re-enter a correct card number.",
      },
      {
        question: "Can waiting for a retry fix this decline?",
        answer: "No. A malformed card number stays malformed on every attempt.",
      },
      {
        question:
          "Does Foxhound currently treat `invalid_number` with a dedicated, no-retry email flow?",
        answer:
          "Yes. Foxhound has no named rule for this code today and treats it as unknown. It runs no automatic retry and sends a card update email.",
      },
      {
        question: "What is the most reliable way to resolve `invalid_number` for a customer?",
        answer:
          "Send the customer to the payment update page to re-enter the card number. That is the only action that changes the outcome.",
      },
      {
        question: "Should a merchant treat `invalid_number` as a sign of fraud or a stolen card?",
        answer:
          "Generally no. This decline usually reflects a formatting or entry error at submission. It is not evidence of a compromised card.",
      },
    ],
  },

  no_action_taken: {
    meaning:
      "`no_action_taken` is the Stripe decline code for a card declined for an unknown reason. It typically means the bank did not act on the authorization request. Often the request was incomplete or the bank processing system had an issue at that moment. Foxhound has no named rule for this code and treats it as unknown. It runs no automatic retry.",
    whyItHappens:
      "Recurring billing submits authorization requests automatically. A request can be malformed or incomplete. It can also arrive while the bank systems have a processing issue. The bank may then not act on it at all. A healthy funded account can still produce a `no_action_taken` decline on a renewal.",
    howToFix:
      "Yes. The bank did not act on the request and a later resend can work. Foxhound does not retry this code yet. It sends the same card update email that expired card declines get. The card is usually fine. Follow up directly on the account if the pattern repeats.",
    faqs: [
      {
        question: "Does `no_action_taken` mean the bank rejected the payment?",
        answer:
          "Not exactly. The bank did not act on the authorization request at all. The cause is often an incomplete request or a processing issue at the bank.",
      },
      {
        question: "Does the Foxhound decline classifier name `no_action_taken`?",
        answer:
          "No. Foxhound treats it as unknown. It runs no automatic retry and sends a card update email.",
      },
      {
        question: "Does Foxhound treat a code the classifier does not name as risky?",
        answer:
          "Foxhound treats it with caution. It does not retry a code it does not recognize. The named network codes get retries.",
      },
      {
        question: "Should I contact the customer right after a `no_action_taken` decline?",
        answer:
          "In principle a retry is the better first step because the bank likely did not fully process the request. Foxhound does not retry this code yet. The card update email is the first step.",
      },
      {
        question: "How does `no_action_taken` differ from a hard decline like a closed account?",
        answer:
          "A hard decline reflects a definite state of the account or card that a retry cannot change. `no_action_taken` reflects a request the bank did not fully process. It is retryable in principle though Foxhound does not retry it yet.",
      },
    ],
  },

  currency_not_supported: {
    meaning:
      'Stripe declined this payment because the card cannot be charged in the currency of the transaction. Stripe defines it as "the card doesn\'t support the specified currency." Some cards process only specific currencies. Often that is only the home currency of the cardholder. The balance and the standing of the card do not matter.',
    whyItHappens:
      "This happens most often when a business changes its billing currency or expands into a new region. It also happens when the card comes from a country with a different currency than the subscription. A reissued card can support fewer currencies than the original card. The card may be valid and funded.",
    howToFix:
      "No, not in the same currency. The same charge in the same currency on the same card fails every time. Offer a currency the card supports if your billing system supports multiple settlement currencies. Otherwise ask the customer for a different card that supports your billing currency. Flag a cluster of this code to a person on your team. A cluster can mean you bill in the wrong currency for a market.",
    faqs: [
      {
        question: "Does `currency_not_supported` mean the card is out of money?",
        answer:
          "No. It has nothing to do with balance. The card is not set up to process charges in the currency of the transaction.",
      },
      {
        question: "Will retrying the same charge eventually work?",
        answer:
          "No, not in the same currency. Time and repeated attempts do not change the mismatch.",
      },
      {
        question: "What is the fix?",
        answer:
          "Bill the customer in a currency the card supports if your system allows multiple settlement currencies. Otherwise ask for a different card that supports your billing currency.",
      },
      {
        question: "Does Foxhound retry this code automatically today?",
        answer:
          "No. Foxhound has no named rule for `currency_not_supported` and runs no automatic retry. It sends a card update email. That email is a coarse fit for a currency mismatch but it prompts a person to look at the account.",
      },
      {
        question: "Should I be concerned if I see a cluster of this code across many customers?",
        answer:
          "It is worth a look. A cluster can point to a currency support issue in one market or to a recent pattern of reissued cards among your customers.",
      },
    ],
  },

  call_issuer: {
    guide: "stripe-call-issuer",
    meaning:
      'Stripe declined this payment and the cardholder must call the bank before the charge can go through. Stripe defines the code as "the card was declined for an unknown reason." In practice the issuing bank usually wants to speak with the cardholder first. The cause is often a security hold or a verification step. You cannot see what triggered the hold and cannot resolve it yourself.',
    whyItHappens:
      "On recurring billing `call_issuer` can appear when the bank security system flags the transaction for extra verification. It can appear after a card is reissued and needs a confirmation call. The bank may also hold the account for reasons unrelated to you. Typically only the cardholder can clear it by phone with the bank.",
    howToFix:
      "Sometimes. A retry can work only after the cardholder contacts the bank. A retry with no change will most likely hit the same hold. Tell the customer clearly that the bank has asked for a call. A message to update the card is the wrong message here because the same bank can place the same hold on a new card. The charge or a retry should go through normally after the call.",
    faqs: [
      {
        question: "What does the customer actually need to do?",
        answer:
          "Call the bank. The issuer has placed a hold. The cardholder typically must verify something with the issuer before the charge will go through.",
      },
      {
        question: 'Will a generic "update your card" email fix this?',
        answer:
          "Usually not. The same kind of hold can reappear on a new card if the customer does not call the bank. The issue is the bank verification process and not the card number.",
      },
      {
        question: "Does Foxhound know to send a different message for this code?",
        answer:
          "Not yet. Foxhound has no named rule for `call_issuer` and runs no automatic retry. It sends the standard card update email without a request to call the bank.",
      },
      {
        question: "Can a scheduled retry succeed for this code?",
        answer:
          "Yes. A later retry on the same card can succeed once the customer has called the bank and the hold is cleared. No new payment method is needed.",
      },
      {
        question: "Is this a sign of fraud on the account?",
        answer:
          "Not necessarily. It is often a routine security or verification hold from the issuing bank. It does not indicate wrongdoing by the cardholder or by you.",
      },
    ],
  },

  duplicate_transaction: {
    meaning:
      'Stripe declined this payment because it looks like a duplicate. Stripe defines it as "a transaction with identical amount and credit card information was submitted very recently." Card networks and issuing banks use duplicate detection to prevent accidental double charges. The cause is most often in your integration and not the customer card.',
    whyItHappens:
      "For recurring billing `duplicate_transaction` usually points to the billing integration. A webhook can fire more than once for the same invoice and trigger two charge attempts. An automated retry can overlap with a manual retry from a support agent. Two processes can try to collect on the same invoice at the same time. The customer card is very likely fine.",
    howToFix:
      "Sometimes. An immediate retry of the same charge will likely trigger the same duplicate check. Check your own integration first and find out why two attempts happened. One cleanly spaced retry after the duplicate detection window has passed will usually succeed. The card and the amount were not the problem.",
    faqs: [
      {
        question: "Is `duplicate_transaction` usually the fault of the customer?",
        answer:
          "No. It almost always reflects two nearly identical charge attempts sent close together from the merchant side.",
      },
      {
        question: "Should I retry immediately?",
        answer:
          "Not right away. An immediate retry with the same amount and card can trigger the same duplicate check. Space the retry out and find out why two attempts happened.",
      },
      {
        question: "What should I check in my own systems?",
        answer:
          "Look for a webhook that fires more than once for the same invoice. Look for automated and manual retries that overlap. Look for two processes that try to collect on the same invoice at once.",
      },
      {
        question: "Does Foxhound handle this differently from other unclassified codes?",
        answer:
          "No. Foxhound treats it as unknown like every other unrecognized code and runs no automatic retry. The email fallback is an imperfect fit because the card was not the problem. Review this code by hand if it recurs.",
      },
      {
        question: "If I see this code repeatedly, what does that mean?",
        answer:
          "It is a strong signal to audit your billing integration for overlapping retries or duplicate webhooks. It does not mean something is wrong with the cards of your customers.",
      },
    ],
  },
};
