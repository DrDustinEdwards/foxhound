import type { DeclineCodeContent } from "./content";

export const SOFT_DECLINE_CONTENT: Record<string, DeclineCodeContent> = {
  insufficient_funds: {
    metaDescription:
      "insufficient_funds means the card was short on money or credit when Stripe charged it. A retry after payday often clears it, so retry before you email.",
    guide: "stripe-insufficient-funds",
    meaning:
      "`insufficient_funds` means the available balance or credit limit was lower than the charge amount when Stripe attempted it. The card is valid and the account is real. The customer generally intends to pay. It is a soft decline and one of the most reliably retryable codes.",
    whyItHappens:
      "For subscriptions this code is almost always a timing mismatch. Recurring billing fires on a fixed date set at signup. Customer income arrives on its own schedule. Many US employees are paid on the 1st and 15th or on Fridays. Employees paid monthly usually see a deposit around month end. A renewal that lands a day or two before payday can fail even though the money arrives 48 hours later.",
    howToFix:
      "Yes. Better timing is often all it takes. A charge that fails on the 13th often clears on the 15th or after the next payday. A retry near the 1st, the 15th, or a Friday has the best chance. Retry before you email the customer.",
    faqs: [
      {
        question: "Does `insufficient_funds` Mean the Customer Cannot Afford the Subscription?",
        answer: "Not usually. The charge typically landed before the next deposit.",
      },
      {
        question: "Why Does a Charge Fail on the 13th but Succeed If Retried on the 15th?",
        answer:
          "Many customers get paid around the 1st and the 15th. Others get paid on a Friday. A retry a few days after the failure often lands after the balance has replenished.",
      },
      {
        question: "Should Merchants Email the Customer as Soon as This Code Appears?",
        answer:
          "It is usually unnecessary. An early email can create friction over a problem that resolves itself. Retry with better timing first.",
      },
      {
        question: "Is `insufficient_funds` More Common for Subscriptions Than One-Time Purchases?",
        answer:
          "Yes. Subscription billing dates are fixed in advance and do not move with the pay schedule. A customer starts a one-time purchase when they know they can afford it.",
      },
      {
        question: "How Does Foxhound Decide When to Email the Customer?",
        answer:
          "Foxhound retries the charge silently 4 hours into the sequence. It sends the first email an hour later if that retry fails. Further retries run on day 2 and day 21 between the emails.",
      },
    ],
  },

  do_not_honor: {
    metaDescription:
      "do_not_honor means the bank declined the charge and did not say why. Retry hours later, not right away, and email the customer only if the retries fail.",
    guide: "stripe-do-not-honor",
    meaning:
      '`do_not_honor` means the issuing bank declined the charge without telling Stripe why. It is a soft decline and the most common decline reason on the card networks. It maps to response code "05" in the ISO 8583 standard. Banks use it as a catch-all. It does not mean the card is closed or the account is fraudulent.',
    whyItHappens:
      "Banks route many situations through this code. A temporary fraud flag and a reached spending limit are two of them. A velocity trigger or an internal bank system issue can also cause it. Recurring billing triggers it more than one-time purchases. A subscription charge in a 3am batch run looks different to a bank fraud model than a purchase made by hand at 2pm. Other charges on the same card around the billing cycle make a velocity trigger more likely.",
    howToFix:
      "Yes. Handle it the same way as `generic_decline`. An immediate retry usually fails for the same reason as the first attempt. A retry hours later succeeds far more often because a temporary hold or fraud flag has had time to clear. Keep retries to the maximum of eight that Stripe recommends. Email the customer only after automated retries have failed.",
    faqs: [
      {
        question: "Is `do_not_honor` Worse Than a Generic Decline?",
        answer:
          'No. Both are the same underlying issuer behavior. `do_not_honor` maps directly to the network code "05". `generic_decline` is a broader Stripe label that often covers the same situations.',
      },
      {
        question: "Does This Code Mean Fraud Was Suspected on My Card?",
        answer:
          "Sometimes. A fraud hold is one of several possible causes. Spending limits and velocity triggers are others. Bank system issues can cause it too.",
      },
      {
        question:
          "Why Do Subscription Charges Hit `do_not_honor` More Than a One-Time Purchase Would?",
        answer:
          "Overnight batch billing runs look different to automated bank fraud screening than a single purchase the customer starts. Recurring charges stacked across several merchants look different too.",
      },
      {
        question: "Should the Retry Happen Right After the Decline?",
        answer:
          "No. An immediate retry usually fails because the same condition is still active. Retries spaced over hours give temporary holds time to clear.",
      },
      {
        question: "Does Foxhound Email the Customer as Soon as This Code Appears?",
        answer:
          "No. Foxhound first retries silently 4 hours into the sequence. The customer receives the first email only if that retry fails to recover the charge.",
      },
    ],
  },

  generic_decline: {
    metaDescription:
      "generic_decline means the card was declined with no specific reason. Space your retries over hours or days, then ask the customer to update the card.",
    guide: "stripe-generic-decline",
    meaning:
      "`generic_decline` means the card issuer declined the charge without giving Stripe a specific reason. It can also mean that Stripe Radar or Adaptive Acceptance blocked the payment before it reached the network. It is a soft decline. It does not mean the card is closed or stolen. Banks use it as a catch-all for temporary situations such as a fraud flag that clears within hours or a short hold on the account.",
    whyItHappens:
      "A spending limit or a bank system problem can cause this code. Recurring charges hit it more often than one-time purchases. Bank fraud systems apply stricter scrutiny to charges that look like recurring billing. A charge in a 2am batch run reads differently than a charge the customer starts at checkout. Several charges on the card in a short window can also trip a velocity limit. Your own Stripe Radar rules can produce a `generic_decline` when a transaction matches a risk pattern.",
    howToFix:
      "Yes. Do not retry right away. The condition that caused the decline is usually still present minutes later. Space retries over hours or days and track how many you have made. Card networks limit how many times you can reattempt a charge. Stripe recommends a maximum of eight retries for charges that permit them. Ask the customer to update or confirm the payment method once retries run out.",
    faqs: [
      {
        question: "Does `generic_decline` Mean My Card Is Blocked?",
        answer:
          "No. The issuer declined one charge without stating why. The card may work on the next attempt or with a different merchant.",
      },
      {
        question: "Should I Contact My Bank When I See This Code?",
        answer:
          "It rarely helps. Banks typically will not disclose the reason behind a `generic_decline`.",
      },
      {
        question:
          "Why Did My Subscription Renewal Fail With This Code When My One-Time Purchase Last Month Went Through Fine?",
        answer:
          "Bank fraud systems apply more automated scrutiny to recurring charges. Batch billing runs often happen overnight and can look unusual next to a purchase the customer starts.",
      },
      {
        question: "How Many Times Can a Merchant Retry a `generic_decline` Charge?",
        answer:
          "Card networks limit how many times you can reattempt a single charge. Stripe recommends a maximum of eight retries for charges that permit retries. Retry pacing matters as much as retry count.",
      },
      {
        question: "Will I Get an Email Every Time a Retry Fails?",
        answer:
          "No. The first Foxhound retry runs silently. The customer hears from the merchant only once it fails. Emails and retries then follow one fixed sequence.",
      },
    ],
  },

  card_declined: {
    metaDescription:
      "card_declined is Stripe's error code for any declined card. The real reason is in decline_code, so read that before you retry or email the customer.",
    meaning:
      "`card_declined` is the Stripe error code for a declined card. The reason is in the separate `decline_code` field. A payment that shows `card_declined` alone came back without one. Foxhound treats it as a soft decline. Stripe sometimes returns a Radar risk_level in the raw event data alongside it. That risk_level is separate metadata and not part of the decline code. `generic_decline` is the broader unknown-reason label and includes declines made by Stripe Radar or Adaptive Acceptance. Treat both codes the same way.",
    whyItHappens:
      "Recurring billing sees this code more often than one-time checkout. Automated bank fraud screening treats scheduled charges differently from charges the customer starts. A charge at an odd hour in a batch billing run is more likely to be flagged. A charge that closely follows other charges on the same card is too. The code cannot tell you whether the cause was fraud screening or a limit.",
    howToFix:
      "Yes. The safe assumption is a temporary cause such as a momentary risk flag or a limit. An immediate retry rarely helps because the condition is usually unchanged seconds later. Retry on a delay and watch card network retry caps. Do not build retry logic that assumes a specific cause. Give at least one spaced retry a chance before you email the customer.",
    faqs: [
      {
        question: "What Is the Difference Between `card_declined` and `generic_decline`?",
        answer:
          "Both are unspecified soft declines. `generic_decline` is the broader unknown-reason category and includes cases where Stripe risk systems stepped in. `card_declined` alone carries even less detail.",
      },
      {
        question: "Does a Radar risk_level Attached to This Decline Change How It Is Handled?",
        answer:
          "The Foxhound classifier keys on the code string alone. It treats this code the same whatever risk_level the raw event shows.",
      },
      {
        question: "Is `card_declined` Retryable?",
        answer:
          "Yes. It is treated as a soft decline. A delayed automatic retry is the right first move.",
      },
      {
        question: "Should I Email the Customer the Moment I See `card_declined`?",
        answer:
          "No. Give a spaced retry a chance first. An immediate email creates friction over a decline that a retry can resolve.",
      },
      {
        question: "How Quickly Does Foxhound Try Again After This Code?",
        answer:
          "Retries run automatically in the background on a spaced schedule. Emails follow when a retry fails.",
      },
    ],
  },

  transaction_not_allowed: {
    metaDescription:
      "transaction_not_allowed means the bank declined the charge for an unstated reason. Ask your customer to call the bank or use a different card.",
    guide: "stripe-transaction-not-allowed",
    meaning:
      "`transaction_not_allowed` is the Stripe label for a decline the issuing bank returned without a specific stated reason. It often appears when the bank has restricted the type of transaction attempted. It also appears when the card does not support that type of transaction. It does not mean the account is closed.",
    whyItHappens:
      "Some banks restrict recurring or online transactions specifically. A card can work in person or for a one-time online checkout and still be blocked for recurring billing. Some prepaid and debit cards are issued without recurring-payment support. The same is true of some corporate or virtual cards. In other cases the cardholder never opted in to that transaction type with the bank.",
    howToFix:
      "No. Stripe lists `transaction_not_allowed` among the hard declines. It does not retry the card until the customer adds a new payment method. Ask the customer to approve the charge with the bank or to use a different card.",
    faqs: [
      {
        question: "Does `transaction_not_allowed` Mean My Card Is Blocked Entirely?",
        answer:
          "Not necessarily. The issuing bank often does not permit recurring or online billing on that card. Other transaction types on the same card can work fine.",
      },
      {
        question: "Why Would a Card Work for a One-Time Purchase but Fail as a Subscription?",
        answer:
          "Some banks and some card types restrict or exclude recurring transactions. Certain prepaid or debit cards are examples. General purchases on those cards can still go through.",
      },
      {
        question: "Is It Worth Retrying a `transaction_not_allowed` Decline?",
        answer:
          "No. The bank restricts that kind of charge on the card. Ask the customer to call the bank or to use a different card.",
      },
      {
        question: "What Should a Customer Do If This Keeps Happening on Their Subscription?",
        answer:
          "Try a different card. A standard credit card or a full-service debit card is best because some restrictions are tied to the card type.",
      },
      {
        question: "Does Foxhound Treat This Differently From a Soft Decline?",
        answer:
          "Yes. Stripe lists `transaction_not_allowed` among the hard declines it does not retry until a new payment method appears. Foxhound does not retry it either. Its emails ask the customer to update the payment method.",
      },
    ],
  },

  withdrawal_count_limit_exceeded: {
    metaDescription:
      "withdrawal_count_limit_exceeded means the card has hit its balance or credit limit. Retry after a payday or reload, then ask for another card.",
    meaning:
      "`withdrawal_count_limit_exceeded` means the customer has exceeded the balance or credit limit available on the card. That is the official Stripe definition. The name comes from debit and prepaid card terminology. It is a soft decline.",
    whyItHappens:
      "The name suggests a count of card uses. The Stripe definition ties it to balance and credit limit instead. It appears when a recurring charge exceeds the preset balance on a prepaid or debit card. It also appears when a credit card is close to its limit at renewal. The code is more common on prepaid and debit cards than on traditional credit cards.",
    howToFix:
      "Yes. The cause is a balance or limit constraint like `insufficient_funds`. An immediate retry usually hits the same limit. Retry on a delay after a likely replenishment such as a payday or a prepaid card reload. A statement cycle reset can also clear it. Ask the customer to add a different card if retries keep failing over multiple cycles. The card limit may then be permanently too low for the subscription amount.",
    faqs: [
      {
        question: "Does This Code Mean the Card Has Been Used Too Many Times?",
        answer:
          "Not according to the Stripe definition. The code means the charge amount exceeded the balance or credit limit available on the card.",
      },
      {
        question: "Is This Decline More Common on Certain Card Types?",
        answer:
          "Yes. It appears more on prepaid and debit cards than on standard credit cards. Those cards carry hard balance ceilings.",
      },
      {
        question: "Should a Merchant Retry Immediately After This Decline?",
        answer:
          "No. An immediate retry usually hits the same limit. Time the retry around a likely replenishment such as a payday or a reload.",
      },
      {
        question: "What If the Same Card Keeps Failing With This Code Every Billing Cycle?",
        answer:
          "The card limit may be too low for the subscription amount. Prompt the customer directly to switch to a different card.",
      },
      {
        question: "Does Foxhound Notify the Customer Right Away When This Code Appears?",
        answer:
          "No. Foxhound runs a silent retry first. It sends your branded recovery email only if that retry does not recover the charge.",
      },
    ],
  },
};
