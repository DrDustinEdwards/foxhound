import type { DeclineCodeContent } from "./content";

export const NETWORK_DECLINE_CONTENT: Record<string, DeclineCodeContent> = {
  processing_error: {
    metaDescription:
      "processing_error means something broke between Stripe and the bank. Retry after a few hours and again the next day before you bother the customer.",
    guide: "stripe-processing-error",
    meaning:
      "`processing_error` means an error occurred while processing the card. Something broke between Stripe and the issuing bank during the transaction. The issuer did not reject the card. It is not a fraud flag or an expired card.",
    whyItHappens:
      "The most common cause is an outage or a maintenance window at the issuing bank. These usually last minutes to a few hours. A second cause is a network timeout between Stripe and the issuing bank. None of these causes involves the card or balance.",
    howToFix:
      "Yes. A retry after a short delay resolves most cases. Retry first after 2 to 6 hours and again at about 24 hours. Hold any customer email until the retries are exhausted. The customer did not cause this decline.",
    faqs: [
      {
        question: "Does `processing_error` Mean the Card Was Declined?",
        answer:
          "Not in the usual sense. The issuer did not reject the card for fraud or funds. A technical fault interrupted the transaction before it could complete.",
      },
      {
        question: "Should I Email the Customer Right Away When I See `processing_error`?",
        answer:
          "No. The cause is technical and usually clears within hours. Wait until the retries have run.",
      },
      {
        question:
          "How Long Should I Wait Before Retrying a Charge That Failed With `processing_error`?",
        answer:
          "Retry first between 2 and 6 hours after the failure. Retry again at about 24 hours.",
      },
      {
        question: "Is `processing_error` the Same Thing as a Card Being Declined for Fraud?",
        answer:
          "No. A fraud decline comes from risk systems at Stripe or the issuing bank. `processing_error` comes from a fault in the technical processing chain.",
      },
      {
        question:
          "Will Retrying the Same Charge Repeatedly Eventually Work If `processing_error` Keeps Recurring?",
        answer:
          "The first or second retry usually succeeds once the outage clears. Some charges keep failing with this code over several days. Treat those as a card issue and contact the customer.",
      },
    ],
  },

  card_error: {
    metaDescription:
      "card_error is a Stripe error type, not a decline code. Check decline_code for the reason, and retry after a short delay when a payment came back without one.",
    meaning:
      "`card_error` is the Stripe error type for a card payment that failed. It is not a decline code. The reason for the failure is in the separate `decline_code` field. A payment that shows `card_error` alone came back without one.",
    whyItHappens:
      "Stripe puts every card failure under this type. A payment with no decline code most often failed during processing. The type alone says nothing about the balance or standing.",
    howToFix:
      "Yes. A retry after a short delay resolves most cases without involving the customer. A first retry within a few hours catches most of these faults. Some charges keep failing with this code across several spaced attempts. Stop retrying those and ask the customer to enter the card again.",
    faqs: [
      {
        question: "Is `card_error` Different From `processing_error`?",
        answer:
          "Yes. `processing_error` is a decline code for a fault while the card was processed. `card_error` is the error type that every card failure carries.",
      },
      {
        question: "Does This Affect Only Certain Card Types?",
        answer: "No. No card type is more prone to it. The type covers every card failure.",
      },
      {
        question: "Will the Customer Notice Anything If a Retry Succeeds Quickly?",
        answer: "No. The customer does not see a quick retry that succeeds.",
      },
      {
        question:
          "Should Repeated `card_error` Failures Against the Same Card Be Treated as a Sign the Stored Card Data Is Bad?",
        answer:
          "Yes. The code may keep recurring on the same card across several spaced retries. Ask the customer to enter the card again because the stored record may be the problem.",
      },
      {
        question: "Is `card_error` a Fraud Signal?",
        answer:
          "Not by itself. Every card failure carries this type. A fraud decline carries it too. The decline code is what shows a fraud decision.",
      },
    ],
  },

  issuer_not_available: {
    metaDescription:
      "issuer_not_available means Stripe couldn't reach the bank that issued the card. It's usually brief, so retry in a few hours before you contact the customer.",
    meaning:
      "`issuer_not_available` means Stripe could not reach the card issuer. The payment could not be authorized. The bank did not say no. The bank did not respond at all.",
    whyItHappens:
      "The problem is availability at the issuer. A bank maintenance window or an outage can leave the request unanswered. A connection problem on the authorization network does the same. A healthy card with enough balance can fail a renewal because the bank was unreachable at that moment. The code says nothing about the balance or intent.",
    howToFix:
      "Yes. The same charge typically goes through once the issuer is reachable again. Retry first a few hours later to catch short outages. Retry again about 24 hours later to catch longer maintenance windows. Do not contact the customer before the retries have run.",
    faqs: [
      {
        question: "Does `issuer_not_available` Mean the Card Was Rejected?",
        answer:
          "No. The request did not reach the bank or the bank did not respond. The issuer did not evaluate the card.",
      },
      {
        question: "Is `issuer_not_available` Connected to the Account Balance or Credit Standing?",
        answer: "No. It is a connectivity and availability issue at the issuing bank.",
      },
      {
        question: "How Quickly Does `issuer_not_available` Usually Resolve?",
        answer: "Most cases clear within a few hours. A small number take closer to a day.",
      },
      {
        question:
          "Should I Flag the Account or Restrict Access After an `issuer_not_available` Decline?",
        answer: "No. The cause sits entirely with the bank. Retry the charge.",
      },
      {
        question:
          "Does Foxhound Treat `issuer_not_available` Differently From a Card-Declined-for-Funds Error?",
        answer:
          "Yes. Foxhound classifies it as a network decline. That means faster automatic retries and no customer email while those retries are in progress.",
      },
    ],
  },

  try_again_later: {
    metaDescription:
      "try_again_later is a deprecated Stripe decline code for an unknown, usually temporary block. Retry after a few hours and again the next day.",
    meaning:
      "`try_again_later` means the card was declined for an unknown reason. Stripe marks this code as deprecated. The bank gave no specific reason such as insufficient funds or fraud. In practice it works as a temporary block. It is not a final verdict on the card.",
    whyItHappens:
      "The code often appears when the issuer had a momentary problem authorizing the request. An internal check may have timed out. A risk scoring step may have returned an inconclusive result. A temporary hold may have been in place for reasons unrelated to the balance. Treat it the same as `processing_error`.",
    howToFix:
      "Yes. Waiting a short time and charging again resolves most cases. Retry first after 2 to 6 hours and again at about 24 hours. Hold the customer email until the retries are exhausted. The card is likely not at fault.",
    faqs: [
      {
        question: 'What Does It Mean When Stripe Declines a Card for an "Unknown Reason"?',
        answer:
          "The issuing bank gave Stripe no specific reason such as insufficient funds or a fraud flag. `try_again_later` is the label for that generic decline.",
      },
      {
        question: "Is `try_again_later` a Sign the Card Is No Longer Valid?",
        answer:
          "Not by itself. Nothing in the code says the card is closed or expired. It is a temporary block far more often than a permanent one.",
      },
      {
        question:
          "Should I Ask the Customer to Switch Payment Methods After One `try_again_later` Decline?",
        answer:
          "Not immediately. The code often resolves on retry. Retry in the background first and involve the customer only if the retries fail.",
      },
      {
        question: "How Is `try_again_later` Different From `processing_error`?",
        answer:
          "`processing_error` points to a technical failure during processing. `try_again_later` is a vaguer decline with no reason given. Both are transient and retryable.",
      },
      {
        question: "Does Foxhound Wait Before Retrying a `try_again_later` Decline?",
        answer:
          "Foxhound classifies it as a network decline. It can retry network declines sooner than declines tied to the card or balance because the issue is presumed to be transient.",
      },
    ],
  },

  service_unavailable: {
    metaDescription:
      "service_unavailable means a payment system was down when you charged the card. Retry within a few hours and again the next day. The card is not at fault.",
    meaning:
      "`service_unavailable` means a payment system was temporarily unavailable when the charge was attempted. Stripe does not list it in the decline code table. It says nothing about the card or the cardholder.",
    whyItHappens:
      "A payment runs through a chain of systems from the payment gateway to the issuing bank. One link in that chain was temporarily down or overloaded. This can cluster around batch renewal runs where many subscriptions bill on the same day or in the same hour. It can also occur during scheduled maintenance. None of this reflects on the customer or the card.",
    howToFix:
      "Yes. The unavailable service has typically come back by the time of a retry. Retry first within a few hours and again at about one day. Check whether these declines cluster around your renewal times because that points to volume strain. Hold customer emails until the retries have run.",
    faqs: [
      {
        question: "Is `service_unavailable` the Same as the Bank Being Down?",
        answer:
          "Not necessarily. Any part of the processing chain may have been temporarily unavailable. The code does not point to the bank specifically.",
      },
      {
        question: "Does `service_unavailable` Mean There Is a Problem With the Card?",
        answer:
          "No. It is a systems availability issue in the payment infrastructure. It says nothing about the balance or whether the card is valid.",
      },
      {
        question: "Why Would `service_unavailable` Cluster Around Certain Times of Day or Month?",
        answer:
          "Your renewals may batch together at one hour or date. That volume spike can occasionally strain part of the processing chain.",
      },
      {
        question: "Should I Retry Immediately After Seeing `service_unavailable`?",
        answer:
          "An immediate retry sometimes works. Waiting a few hours gives the affected system more time to recover and improves the odds.",
      },
      {
        question:
          "Does Foxhound Distinguish `service_unavailable` From a Hard Decline Like an Expired Card?",
        answer:
          "Yes. Foxhound classifies `service_unavailable` as a retryable network decline. Expired cards go into a separate bucket that skips the early silent retries. Foxhound retries an expired card once late in the sequence and only if the card has been updated.",
      },
    ],
  },

  card_not_supported: {
    metaDescription:
      "card_not_supported means the card can't be used for this kind of purchase, often a recurring charge. Ask your customer for a different card.",
    meaning:
      "`card_not_supported` means the card does not support this type of purchase. It shows up on some prepaid cards and certain international card products. The card may work for other purchases but is not set up for recurring billing.",
    whyItHappens:
      "Some prepaid cards are issued only for one-time purchases at the point of sale. Some cards issued outside your primary market carry network restrictions that block subscription charges. Some issuing banks configure a card product to refuse recurring charges. The cause is a limit of the card and not a bank outage. Foxhound does not file it with the technical network declines.",
    howToFix:
      "Rarely. Stripe says the customer needs to contact the card issuer to make sure the card can be used for this type of purchase. A retry asks the same card to do something it is not set up to do. Tell the customer that the card does not support recurring charges and ask for a different card.",
    faqs: [
      {
        question: "Why Would a Working Credit Card Get Declined With `card_not_supported`?",
        answer:
          "The card product may not be set up for recurring charges even though it works for one-time purchases. This is common with certain prepaid and international cards.",
      },
      {
        question: "Is `card_not_supported` a Sign of Fraud?",
        answer:
          "No. It is a capability limit on the card product. It is unrelated to fraud screening.",
      },
      {
        question: "Will Retrying a `card_not_supported` Decline Eventually Work?",
        answer:
          "Rarely. A retry can work if the block was a temporary network restriction. Retries keep failing when the card product does not support recurring billing. In that case the customer needs a different payment method.",
      },
      {
        question:
          "How Should the Customer Email Differ for `card_not_supported` Versus a Technical Network Decline?",
        answer:
          "Be specific. Say that the card does not support recurring charges and ask for another payment method.",
      },
      {
        question:
          "Does Foxhound Retry `card_not_supported` the Same Way It Retries a Technical Decline Like `processing_error`?",
        answer:
          "No. A technical decline gets a background retry before any customer email. `card_not_supported` gets no silent retry because retrying the same card rarely helps. Foxhound starts with the email that asks the customer for a different card.",
      },
    ],
  },

  reenter_transaction: {
    metaDescription:
      "reenter_transaction means the bank could not process the payment and gave no reason. Retry in a few hours before you ask the customer for a new card.",
    meaning:
      "`reenter_transaction` means the issuer could not process the payment for an unknown reason. It carries no specific reason such as insufficient funds or fraud. Something did not go through cleanly at the issuer. Submitting the transaction again is the expected next step.",
    whyItHappens:
      "Systems at the issuing bank hit a problem handling that authorization request. Nothing is wrong with the card or the account. The cause can be a brief processing fault or a transient state that cleared shortly after. No person is present on a subscription charge to retry it at once. Nothing happens until your retry schedule tries the charge again.",
    howToFix:
      "Yes. The code points to a transient issue and not a final rejection. Retry first a few hours after the failure and again about 24 hours later if needed. Do not ask the customer to update the card until the retries have run.",
    faqs: [
      {
        question: 'What Does "Reenter Transaction" Actually Mean in Plain Terms?',
        answer:
          "The issuing bank could not process the payment request as submitted. The reason is not specified. The expected fix is to submit the transaction again.",
      },
      {
        question: "Does `reenter_transaction` Indicate a Problem With the Card?",
        answer:
          "No. The issuer could not process the transaction. The failure is not about available funds or whether the card is valid.",
      },
      {
        question: "How Is `reenter_transaction` Different From `try_again_later`?",
        answer:
          "Both are transient declines with an unknown reason. `try_again_later` reads as a generic card decline. `reenter_transaction` points to a processing fault at the issuer during the transaction.",
      },
      {
        question: "How Soon Should a Retry Happen After a `reenter_transaction` Decline?",
        answer:
          "Retry first a few hours after the failure. Retry again at about one day if the charge has still not gone through.",
      },
      {
        question:
          "Will Foxhound Email the Customer Right Away About a `reenter_transaction` Decline?",
        answer:
          "No. Foxhound classifies it as a network decline and retries automatically in the background first. It starts your email sequence only if those retries fail.",
      },
    ],
  },
};
