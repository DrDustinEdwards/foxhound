import type { DeclineCodeContent } from "./content";

export const NETWORK_DECLINE_CONTENT: Record<string, DeclineCodeContent> = {
  processing_error: {
    guide: "stripe-processing-error",
    meaning:
      "`processing_error` means an error occurred while processing the card. Something broke between Stripe and the issuing bank during the transaction. The issuer did not reject the card. It is not a fraud flag or an expired card.",
    whyItHappens:
      "The most common cause is an outage or a maintenance window at the issuing bank. These usually last minutes to a few hours. A second cause is a network timeout between Stripe and the issuing bank. None of these causes involves the customer card or balance.",
    howToFix:
      "Yes. A retry after a short delay resolves most cases. Retry first after 2 to 6 hours and again at about 24 hours. Hold any customer email until the retries are exhausted. The customer did not cause this decline.",
    faqs: [
      {
        question: "Does `processing_error` mean the customer card was declined?",
        answer:
          "Not in the usual sense. The issuer did not reject the card for fraud or funds. A technical fault interrupted the transaction before it could complete.",
      },
      {
        question: "Should I email the customer right away when I see `processing_error`?",
        answer:
          "No. The cause is technical and usually clears within hours. Wait until the retries have run.",
      },
      {
        question:
          "How long should I wait before retrying a charge that failed with `processing_error`?",
        answer:
          "Retry first between 2 and 6 hours after the failure. Retry again at about 24 hours.",
      },
      {
        question: "Is `processing_error` the same thing as a card being declined for fraud?",
        answer:
          "No. A fraud decline comes from the issuer risk systems. `processing_error` comes from a fault in the technical processing chain.",
      },
      {
        question:
          "Will retrying the same charge repeatedly eventually work if `processing_error` keeps recurring?",
        answer:
          "The first or second retry usually succeeds once the outage clears. Some charges keep failing with this code over several days. Treat those as a card issue and contact the customer.",
      },
    ],
  },

  card_error: {
    meaning:
      "`card_error` means an error occurred while processing the card. The fault happens while the card is read or validated. The issuing bank did not decide to reject the charge. The transaction failed before it reached that decision.",
    whyItHappens:
      "The usual cause is a malformed or incomplete response from the card network during the card read. A timing gap in that step can also cause it. A short fault at the issuer is another cause. The cause is close to `processing_error` but limited to the card reading and validation step. It says nothing about the customer balance or standing.",
    howToFix:
      "Yes. A retry after a short delay resolves most cases without involving the customer. A first retry within a few hours catches most of these faults. Some charges keep failing with this code across several spaced attempts. Stop retrying those and ask the customer to enter the card again. The stored card record may be corrupted.",
    faqs: [
      {
        question: "Is `card_error` different from `processing_error`?",
        answer:
          "They are closely related technical fault codes. `card_error` covers the card reading and validation step. `processing_error` covers a broader range of technical faults across the transaction.",
      },
      {
        question: "Does this affect only certain card types?",
        answer:
          "No. No card type is more prone to it. The cause is how the card data was read or validated during that attempt.",
      },
      {
        question: "Will the customer notice anything if a retry succeeds quickly?",
        answer: "No. The customer does not see a quick retry that succeeds.",
      },
      {
        question:
          "Should repeated `card_error` failures against the same card be treated as a sign the stored card data is bad?",
        answer:
          "Yes. The code may keep recurring on the same card across several spaced retries. Ask the customer to enter the card again because the stored record may be the problem.",
      },
      {
        question: "Is `card_error` a fraud signal?",
        answer:
          "No. It is a technical fault in reading or validating the card. It is not a risk decision by the issuer or by Stripe.",
      },
    ],
  },

  issuer_not_available: {
    meaning:
      "`issuer_not_available` means Stripe could not reach the card issuer. The payment could not be authorized. The bank did not say no. The bank did not respond at all.",
    whyItHappens:
      "The problem is availability at the issuer. A bank maintenance window or an outage can leave the request unanswered. A connection problem on the authorization network does the same. A healthy card with enough balance can fail a renewal because the bank was unreachable at that moment. The code says nothing about the cardholder balance or intent.",
    howToFix:
      "Yes. The same charge typically goes through once the issuer is reachable again. Retry first a few hours later to catch short outages. Retry again about 24 hours later to catch longer maintenance windows. Do not contact the customer before the retries have run.",
    faqs: [
      {
        question: "Does `issuer_not_available` mean the card was rejected?",
        answer:
          "No. The request did not reach the bank or the bank did not respond. The issuer did not evaluate the card.",
      },
      {
        question:
          "Is `issuer_not_available` connected to the customer account balance or credit standing?",
        answer: "No. It is a connectivity and availability issue at the issuing bank.",
      },
      {
        question: "How quickly does `issuer_not_available` usually resolve?",
        answer: "Most cases clear within a few hours. A small number take closer to a day.",
      },
      {
        question:
          "Should I flag the account or restrict access after an `issuer_not_available` decline?",
        answer: "No. The cause sits entirely with the bank. Retry the charge.",
      },
      {
        question:
          "Does Foxhound treat `issuer_not_available` differently from a card-declined-for-funds error?",
        answer:
          "Yes. Foxhound classifies it as a network decline. That means faster automatic retries and no customer email while those retries are in progress.",
      },
    ],
  },

  try_again_later: {
    meaning:
      "`try_again_later` means the card was declined for an unknown reason. Stripe marks this code as deprecated. The bank gave no specific reason such as insufficient funds or fraud. In practice it works as a temporary block. It is not a final verdict on the card.",
    whyItHappens:
      "The code often appears when the issuer system had a momentary problem authorizing the request. An internal check may have timed out. A risk scoring step may have returned an inconclusive result. A temporary hold may have been in place for reasons unrelated to the cardholder balance. Treat it the same as `processing_error`.",
    howToFix:
      "Yes. Waiting a short time and charging again resolves most cases. Retry first after 2 to 6 hours and again at about 24 hours. Hold the customer email until the retries are exhausted. The card is likely not at fault.",
    faqs: [
      {
        question: 'What does it mean when Stripe declines a card for an "unknown reason"?',
        answer:
          "The issuing bank gave Stripe no specific reason such as insufficient funds or a fraud flag. `try_again_later` is the label for that generic decline.",
      },
      {
        question: "Is `try_again_later` a sign the card is no longer valid?",
        answer:
          "Not by itself. Nothing in the code says the card is closed or expired. It is a temporary block far more often than a permanent one.",
      },
      {
        question:
          "Should I ask the customer to switch payment methods after one `try_again_later` decline?",
        answer:
          "Not immediately. The code often resolves on retry. Retry in the background first and involve the customer only if the retries fail.",
      },
      {
        question: "How is `try_again_later` different from `processing_error`?",
        answer:
          "`processing_error` points to a technical failure during processing. `try_again_later` is a vaguer decline with no reason given. Both are transient and retryable.",
      },
      {
        question: "Does Foxhound wait before retrying a `try_again_later` decline?",
        answer:
          "Foxhound classifies it as a network decline. It can retry network declines sooner than card condition declines because the issue is presumed to be transient.",
      },
    ],
  },

  service_unavailable: {
    meaning:
      "`service_unavailable` means the payment network or the processor service was temporarily unavailable when the charge was attempted. It is a systems availability issue. It is not a judgment on the card or the cardholder.",
    whyItHappens:
      "A payment runs through a chain of systems from the payment gateway to the issuing bank. One link in that chain was temporarily down or overloaded. This can cluster around batch renewal runs where many subscriptions bill on the same day or in the same hour. It can also occur during scheduled maintenance. None of this reflects on the customer or the card.",
    howToFix:
      "Yes. The unavailable service has typically come back by the time of a retry. Retry first within a few hours and again at about one day. Check whether these declines cluster around your renewal times because that points to volume strain. Hold customer emails until the retries have run.",
    faqs: [
      {
        question: "Is `service_unavailable` the same as the customer bank being down?",
        answer:
          "Not necessarily. Any part of the processing chain may have been temporarily unavailable. The code does not point to the bank specifically.",
      },
      {
        question: "Does `service_unavailable` mean there is a problem with the customer card?",
        answer:
          "No. It is a systems availability issue in the payment infrastructure. It says nothing about the card condition or balance.",
      },
      {
        question: "Why would `service_unavailable` cluster around certain times of day or month?",
        answer:
          "Your renewals may batch together at one hour or date. That volume spike can occasionally strain part of the processing chain.",
      },
      {
        question: "Should I retry immediately after seeing `service_unavailable`?",
        answer:
          "An immediate retry sometimes works. Waiting a few hours gives the affected system more time to recover and improves the odds.",
      },
      {
        question:
          "Does Foxhound distinguish `service_unavailable` from a hard decline like an expired card?",
        answer:
          "Yes. Foxhound classifies `service_unavailable` as a retryable network decline. Expired cards go into a separate bucket that skips the early silent retries. Foxhound retries an expired card once late in the sequence and only if the card has been updated.",
      },
    ],
  },

  card_not_supported: {
    meaning:
      "`card_not_supported` means the card does not support this type of purchase. It shows up on some prepaid cards and certain international card products. The card may work for other purchases but is not set up for recurring billing.",
    whyItHappens:
      "Some prepaid cards are issued only for one-time purchases at the point of sale. Some cards issued outside your primary market carry network restrictions that block subscription charges. Some issuing banks configure a card product to refuse recurring charges. The cause is a limit of the card and not a bank outage. Foxhound does not file it with the technical network declines.",
    howToFix:
      "Rarely. Stripe says the customer needs to contact the card issuer to make sure the card can be used for this type of purchase. A retry asks the same card to do something it is not set up to do. Foxhound sends no silent retry for this code and goes straight to customer outreach. Tell the customer that the card does not support recurring charges and ask for a different card.",
    faqs: [
      {
        question: "Why would a working credit card get declined with `card_not_supported`?",
        answer:
          "The card product may not be set up for recurring charges even though it works for one-time purchases. This is common with certain prepaid and international cards.",
      },
      {
        question: "Is `card_not_supported` a sign of fraud?",
        answer:
          "No. It is a capability limit on the card product. It is unrelated to fraud screening.",
      },
      {
        question: "Will retrying a `card_not_supported` decline eventually work?",
        answer:
          "Sometimes. A retry can work if the block was a temporary network restriction. Retries keep failing when the card product does not support recurring billing. In that case the customer needs a different payment method.",
      },
      {
        question:
          "How should the customer email differ for `card_not_supported` versus a technical network decline?",
        answer:
          "Be specific. Say that the card does not support recurring charges and ask for another payment method.",
      },
      {
        question:
          "Does Foxhound retry `card_not_supported` the same way it retries a technical decline like `processing_error`?",
        answer:
          "No. A technical decline gets a background retry before any customer email. `card_not_supported` gets no silent retry because retrying the same card rarely helps. Foxhound starts with the email that asks the customer for a different card.",
      },
    ],
  },

  reenter_transaction: {
    meaning:
      "`reenter_transaction` means the issuer could not process the payment for an unknown reason. It carries no specific reason such as insufficient funds or fraud. Something did not go through cleanly at the issuer. Submitting the transaction again is the expected next step.",
    whyItHappens:
      "The issuer systems hit a problem handling that authorization request. Nothing is wrong with the card or the account. The cause can be a brief processing fault or a transient state that cleared shortly after. No person is present on a subscription charge to retry it at once. The code waits until your retry logic picks it up.",
    howToFix:
      "Yes. The code points to a transient issue and not a final rejection. Retry first a few hours after the failure and again about 24 hours later if needed. Do not ask the customer to update the card until the retries have run.",
    faqs: [
      {
        question: 'What does "reenter transaction" actually mean in plain terms?',
        answer:
          "The issuer systems could not process the payment request as submitted. The reason is not specified. The expected fix is to submit the transaction again.",
      },
      {
        question: "Does `reenter_transaction` indicate a problem with the customer card?",
        answer:
          "No. The issuer could not process the transaction. The failure is not about the card funds or validity.",
      },
      {
        question: "How is `reenter_transaction` different from `try_again_later`?",
        answer:
          "Both are transient declines with an unknown reason. `try_again_later` reads as a generic card decline. `reenter_transaction` points to a processing fault at the issuer during the transaction.",
      },
      {
        question: "How soon should a retry happen after a `reenter_transaction` decline?",
        answer:
          "Retry first a few hours after the failure. Retry again at about one day if the charge has still not gone through.",
      },
      {
        question:
          "Will Foxhound email the customer right away about a `reenter_transaction` decline?",
        answer:
          "No. Foxhound classifies it as a network decline and retries automatically in the background first. It starts your email sequence only if those retries fail.",
      },
    ],
  },
};
