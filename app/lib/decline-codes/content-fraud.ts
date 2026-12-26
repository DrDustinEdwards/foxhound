// Per-code marketing copy for the /decline-codes library.
//
// Two codes needed correction against the source doc rather than a verbatim
// copy: revocation_of_authorization and do_not_try_again were researched and
// written while decline.ts's classifier still defaulted an unrecognized code to
// a silent soft retry (an open, since-fixed safety gap, see
// foxhound-decline-classifier-gap.md). decline.ts now fails closed (an
// unrecognized code resolves to "unknown", never auto-retried) and both codes
// are explicitly classified as fraud (never retried, same bucket as a reported
// lost or stolen card), so their copy here reflects that current, safer reality
// rather than the doc's original gap-disclosure framing.
import type { DeclineCodeContent } from "./content";

export const FRAUD_DECLINE_CONTENT: Record<string, DeclineCodeContent> = {
  fraudulent: {
    guide: "stripe-fraudulent-decline",
    meaning:
      'Stripe blocked this payment because its fraud checks flagged it. Stripe says "the payment was declined because Stripe suspects that it\'s fraudulent." The block comes from Stripe Radar and not from the issuing bank. The card may be valid and the cardholder may be the real owner. Something about the attempt tripped a rule. A mismatched billing address or a card-testing pattern can do that.',
    whyItHappens:
      "A SaaS business usually sees `fraudulent` in two places. The first is signup. Someone tests a stolen card number against your checkout page. The second is a renewal on an older account. A compromised card was used at signup and the fraud signal became clear later. Recurring billing without 3D Secure at signup lets fraudsters validate stolen cards cheaply.",
    howToFix:
      "No. The block comes from a Stripe risk assessment and not from a temporary problem at the bank. Repeated retries can hurt the standing of your account with Stripe. Do not retry. Foxhound sends its fraud emails by default. Use Stop recovery on the payment when the account looks suspicious because a fraudster who created the account would get the email. Check the account age and the billing name. Check for other declined cards and unusual usage. A person can ask an established customer to pay again through a hosted payment page. Lock the account and stop billing when the signals look bad.",
    faqs: [
      {
        question: "Does `fraudulent` mean the customer did something wrong?",
        answer:
          "Not necessarily. It means the Stripe fraud checks flagged the transaction. The cardholder may be legitimate.",
      },
      {
        question: "Can I just retry the charge later?",
        answer:
          "No. A retry is unlikely to succeed. Repeated attempts can affect the risk standing of your account.",
      },
      {
        question: "Should I email the customer to fix their card?",
        answer:
          "Only after you check that the account looks legitimate. Review a new account by hand first. Do the same for an account with other declined cards or unusual usage.",
      },
      {
        question: "Why does Foxhound not send its normal dunning email for this code?",
        answer:
          "Foxhound puts `fraudulent` in its fraud bucket. Foxhound never retries a charge in that bucket and sends the fraud email sequence in place of the normal one. That sequence asks the customer to update the payment method. It does not say why the payment failed.",
      },
      {
        question: "Is this the same as a chargeback?",
        answer:
          "No. A chargeback happens after a successful charge when the cardholder disputes it with the bank. Stripe blocks a `fraudulent` payment before the charge succeeds.",
      },
    ],
  },

  lost_card: {
    guide: "stripe-lost-card",
    meaning:
      'The cardholder reported this card lost. Stripe says "the payment was declined because the card is reported lost." The bank shut the card down. This is not a temporary hold or a balance problem. The block on that card number is permanent.',
    whyItHappens:
      "`lost_card` almost always appears on a renewal for a card that worked before. The customer lost a wallet and called the bank. The bank closed the card the same day. The customer usually still wants your product and has not yet updated the card number everywhere.",
    howToFix:
      "No. The bank closed the card for good and every retry on that card number will fail. Stop retrying at once. The cause is usually a lost wallet and not fraud on the account. Ask the customer for an updated card. Send a plain email that asks for a new payment method. Do not say the card was reported lost.",
    faqs: [
      {
        question: "Is `lost_card` a sign of fraud on the account?",
        answer:
          "Usually not. The customer most often lost the physical card and reported it to the bank. That says nothing about the standing of the customer with you.",
      },
      {
        question: "Should I keep retrying the same card?",
        answer:
          "No. The bank closed that card number for good. Each retry fails and wastes a dunning attempt.",
      },
      {
        question: "What should the customer email say?",
        answer:
          "Keep it plain and calm. Ask the customer to add a new payment method to keep the subscription active. Do not give the reason for the decline.",
      },
      {
        question:
          "Does Foxhound treat `lost_card` the same as an obvious fraud code like `stolen_card`?",
        answer:
          "Yes for retries and automation. Both codes sit in the Foxhound fraud bucket with no automated retries and the fraud email sequence in place of the standard dunning sequence. The cause is usually harmless and calls for a plain message.",
      },
      {
        question: "Will the subscription cancel automatically?",
        answer:
          "That depends on your dunning and cancellation settings. The decline code only tells you the card is dead.",
      },
    ],
  },

  stolen_card: {
    guide: "stripe-stolen-card",
    meaning:
      "The card on file was reported stolen. The issuing bank blocked it for good and no charge against it will succeed. A stolen card carries more risk than a lost card. The card number may be compromised. The subscription may also have been set up using a card that belongs to someone else.",
    whyItHappens:
      "Two different situations produce this code on a recurring charge. In the first a long-time customer had the card stolen and the bank shut it down. In the second someone created the subscription with a stolen card. The two call for opposite responses. Check the account before you contact anyone.",
    howToFix:
      "No. The issuing bank blocked the card for good. Stop all retries at once. Repeated attempts on a stolen card raise the risk of network penalties against your Stripe account. Foxhound sends its fraud emails by default. Check the account for fraud signals. Use Stop recovery on the payment for a suspicious account and review it by hand. That address may not belong to the real cardholder. Ask an established customer to update the payment method the same way you would for a lost card.",
    faqs: [
      {
        question: "Should I retry the charge if I think it might just be a mix-up?",
        answer:
          "No. The bank blocked the card whatever the reason for the theft report. A retry will not succeed and can add risk to your merchant account.",
      },
      {
        question: "Is it safe to email the customer right away?",
        answer:
          "Not before you check the account. The email address on file may not belong to the real cardholder if the subscription is new or shows other fraud signals.",
      },
      {
        question: "What fraud signals should I look for before reaching out?",
        answer:
          "Look for a recently created account or a subscription that started shortly before the decline. Look for unusual usage or other declined cards on the account.",
      },
      {
        question: "How does this differ from `lost_card` in terms of risk?",
        answer:
          "Both leave the card blocked for good. A stolen card report carries a higher chance that the card details were compromised or the account is fraudulent. Take more care before you contact anyone.",
      },
      {
        question: "Does Foxhound send its usual payment-failed email for `stolen_card`?",
        answer:
          "No. `stolen_card` falls in the Foxhound fraud bucket. Foxhound never retries the charge and sends the fraud email sequence. That sequence asks the customer to update the payment method. It does not say why the payment failed.",
      },
    ],
  },

  pickup_card: {
    meaning:
      "The card network considers this card unsafe to use. Stripe says \"the customer can't use this card to make this payment (it's possible it was reported lost or stolen).\" `pickup_card` is a card network response code from in-person payments. It once told a payment terminal to keep the card. An online business has no card to retrieve.",
    whyItHappens:
      "This code is rare for an online SaaS business. On a recurring charge it usually means the same problem as `lost_card` or `stolen_card`. The card was reported to the network as compromised. Treat it as seriously as those two codes.",
    howToFix:
      "No. This is a hard block from the card network. Stop retrying the card at once. Repeated attempts can draw unwanted network attention to your merchant account. Check the account age and whether the subscription started shortly before the decline. Check whether other cards on file were declined. Ask a legitimate customer for a new payment method in a plain message. Foxhound sends its fraud emails by default. Use Stop recovery on the payment for a new or suspicious account.",
    faqs: [
      {
        question:
          "Why would an online subscription business ever see a point-of-sale code like this?",
        answer:
          "Card networks use the same response codes for in-person and online transactions. `pickup_card` is a network instruction tied to lost or stolen cards. It can appear on an online charge with no terminal involved.",
      },
      {
        question: "Is this more serious than a typical decline?",
        answer:
          "Yes. The network considers the card compromised enough to pull it from circulation in person. That is a strong signal online too.",
      },
      {
        question: "Can support just tell the customer to retry with the same card?",
        answer: "No. The card will not work again. The customer needs a different payment method.",
      },
      {
        question: "Should this trigger the same account review as `stolen_card`?",
        answer:
          "Yes. Check the account age and the subscription timing before you contact the customer. Check for other declined cards too.",
      },
      {
        question: "Does the Foxhound dunning sequence run for this code?",
        answer:
          "Not the standard one. This code is in the fraud bucket. Foxhound never retries the charge and runs the fraud email sequence. That sequence asks the customer to update the payment method.",
      },
    ],
  },

  restricted_card: {
    meaning:
      "The issuing bank placed a restriction on this card. Stripe says \"the customer can't use this card to make this payment (it's possible it was reported lost or stolen).\" `restricted_card` and `pickup_card` describe much the same situation. `pickup_card` is the network instruction to retrieve the card. `restricted_card` is the bank restricting the card from further use. This card will not work.",
    whyItHappens:
      "This code appears on recurring billing when a card that worked before has been reported lost or stolen. The bank may also restrict a card over a security concern or a compliance hold. The customer usually still wants the service.",
    howToFix:
      "No. This is a hard restriction from the issuer and not a temporary hold. The same card will keep failing. Stop retrying at once. Look at the account age and how recently the subscription started. Look for other declined cards and unusual usage. Ask the customer to add a new card in a plain message that does not accuse. Foxhound sends its fraud emails by default. Use Stop recovery on the payment when the account looks off.",
    faqs: [
      {
        question: "How is `restricted_card` different from `pickup_card`?",
        answer:
          "`pickup_card` is the network instruction tied to physical card retrieval. `restricted_card` is the issuer describing a restriction on the card. Both point to a card that will not work again.",
      },
      {
        question: "Can the restriction be temporary?",
        answer:
          "It is possible. This code alone cannot tell you whether a restriction is temporary or permanent. Treat it as a hard stop and ask for a new payment method.",
      },
      {
        question: "Should I check the account before emailing the customer?",
        answer:
          "Yes. Check the account age and the subscription start date. Check for other declined cards on file.",
      },
      {
        question: "Will retrying with the same card eventually succeed?",
        answer:
          "No. The restriction comes from the issuing bank. Repeated attempts from your side will not clear it.",
      },
      {
        question: "Does Foxhound run its usual recovery email for this code?",
        answer:
          "No. `restricted_card` sits in the fraud bucket. Foxhound never retries the charge and sends the fraud email sequence in place of its usual recovery email.",
      },
    ],
  },

  security_violation: {
    meaning:
      'The issuing bank blocked this payment over a security concern. Stripe defines the code as "the card was declined for an unknown reason." Banks do not share the details behind most declines. This code generally means the bank believes it detected compromised card data or a fraudulent pattern. It is not a balance or limit problem.',
    whyItHappens:
      "`security_violation` can appear for reasons outside your control. The card number may have appeared in a data breach. The fraud model at the bank may have flagged the transaction pattern. The card may have been reissued recently. It is not usually a sign that you or the customer did anything wrong.",
    howToFix:
      "Generally no. This is a security block at the issuing bank and not a temporary condition like insufficient funds. An immediate retry on the same card is unlikely to succeed. Avoid rapid automated retries. Send a normal email that asks the customer to update or verify the payment method. This code does not need the fraud screening you would apply to a stolen or restricted card. The customer may need to contact the bank to clear the block.",
    faqs: [
      {
        question: "Does `security_violation` mean my customer is doing something wrong?",
        answer:
          "Not necessarily. It usually reflects security systems at the bank reacting to something about the card or the transaction. That can happen to a legitimate cardholder.",
      },
      {
        question: "Should I retry the charge automatically?",
        answer:
          "No. An automatic retry on a bank security block rarely succeeds. It can reinforce the pattern that triggered the block.",
      },
      {
        question: "Can the customer fix this themselves?",
        answer:
          "Often yes. The customer can contact the bank directly. You have no way to clear the block from the outside.",
      },
      {
        question: 'Is it safe to send the customer a normal "update your card" email?',
        answer:
          "Yes. This code does not carry the same account fraud risk as a stolen or restricted card. A plain request to verify or update the payment method is reasonable.",
      },
      {
        question:
          "Why does Foxhound still classify this as fraud rather than a routine soft decline?",
        answer:
          "The code reflects a security block at the bank and not a temporary failure. Foxhound treats that as reason enough to never retry the charge. It sends the fraud email sequence in place of the standard one.",
      },
    ],
  },

  revocation_of_authorization: {
    guide: "stripe-revocation-of-authorization",
    meaning:
      'The cardholder told the bank to stop authorizing recurring charges from your business. Stripe defines the code as "the card was declined for an unknown reason." This is not a card problem or a balance problem. The card may still work everywhere else. It will not work for you.',
    whyItHappens:
      "This code shows up almost only in subscription billing. Customers use this route when they want the charges to stop. Some could not cancel through your product or did not know how. Others decided the bank was faster. It is a strong signal of intent to stop paying.",
    howToFix:
      "No. The cardholder told the bank to block recurring charges from your business. More retries or workarounds create real chargeback risk and ignore a direct instruction from the customer. Stop automated retries and contact the customer directly. Find out why the customer revoked authorization. A customer who wants to continue must give you a fresh payment method and a new authorization. Treat the account as churned and stop billing if the customer does not want to continue.",
    faqs: [
      {
        question: "Does `revocation_of_authorization` mean the card is broken?",
        answer:
          "No. The card can still work everywhere else. The cardholder told the bank to block charges from your business.",
      },
      {
        question: "Why would a customer do this instead of canceling through my product?",
        answer:
          "Often the customer could not find a cancellation flow or did not trust it. Some find a call to the bank faster or more reliable than your app.",
      },
      {
        question: "Does Foxhound automatically stop retrying when it sees this code?",
        answer:
          "Yes. The Foxhound classifier gives `revocation_of_authorization` its own handling with no automatic retry and no multi-step dunning sequence. The customer gets one respectful email with a choice. The customer can cancel and let the subscription end or add a fresh payment method to keep it.",
      },
      {
        question: "What is the risk of retrying anyway?",
        answer:
          "The risk is real chargeback exposure. The customer has already gone to the bank once about this. Another charge after an explicit revocation is likely to produce a dispute.",
      },
      {
        question: "What should I do when I see this code?",
        answer:
          "Stop automated billing on the account and contact the customer directly. Ask whether the customer wants to continue. Collect a fresh payment method and a new authorization if so.",
      },
    ],
  },

  do_not_try_again: {
    guide: "stripe-do-not-try-again",
    meaning:
      'The card network attached an instruction to this decline that says not to try the charge again. Stripe defines the code as "the card was declined for an unknown reason." Stripe marks this code as deprecated. The network does not disclose the exact reason to you. Treat the decline as permanent.',
    whyItHappens:
      "The specific cause behind this code is not shown. On recurring billing it typically appears on a renewal. The network has decided that further attempts on this card and transaction should stop. The reasons are internal to its own risk or compliance systems.",
    howToFix:
      "No. The network told you not to retry. The Foxhound decline classifier recognizes this code and places it in the fraud and hard-decline bucket. That is the same bucket used for a card reported lost or stolen. Foxhound never retries it. Do not schedule manual retries against the same card for this transaction. Contact the customer directly and ask for another payment method.",
    faqs: [
      {
        question: "Does Stripe explain what triggered a `do_not_try_again` decline?",
        answer:
          "No. The Stripe definition is generic. The code name is the network instruction not to attempt the charge again.",
      },
      {
        question: "Does Foxhound automatically stop retrying this code?",
        answer:
          "Yes. The Foxhound classifier places `do_not_try_again` in its fraud and hard-decline bucket. No automatic retry and no background attempt runs against it.",
      },
      {
        question: "Is there anything a merchant still needs to do manually for this code?",
        answer:
          "Not for the automated retry risk. Foxhound already blocks it. Direct outreach for a new payment method tends to resolve it faster than the email sequence.",
      },
      {
        question: "Is this the same as a card being reported lost or stolen?",
        answer:
          "Not necessarily. It is a network instruction not to retry. Several causes can sit behind it and you are not shown which one.",
      },
      {
        question: "Will repeated automatic retries against this code cause problems?",
        answer:
          "They can. A retry after the network says stop can draw the same penalties as a retry on any other hard-blocked card.",
      },
    ],
  },
};
