// Per-code marketing copy for the /decline-codes library.
import type { DeclineCodeContent } from "./content";

export const FRAUD_DECLINE_CONTENT: Record<string, DeclineCodeContent> = {
  fraudulent: {
    metaDescription:
      "fraudulent means the payment was flagged as likely fraud. Don't retry it, and check the account before you ask the customer to pay again.",
    guide: "stripe-fraudulent-decline",
    meaning:
      'Stripe blocked this payment because its fraud checks flagged it. Stripe says "the payment was declined because Stripe suspects that it\'s fraudulent." The block comes from Stripe Radar and not from the issuing bank. The card may be valid and the cardholder may be the real owner. Something about the attempt tripped a rule. A mismatched billing address or a card-testing pattern can do that.',
    whyItHappens:
      "A SaaS business usually sees `fraudulent` in two places. The first is signup. Someone tests a stolen card number against your checkout page. The second is a renewal on an older account. A compromised card was used at signup and the fraud signal became clear later. Recurring billing without 3D Secure at signup lets fraudsters validate stolen cards cheaply.",
    howToFix:
      "No. The block comes from a Stripe risk assessment and not from a temporary problem at the bank. Repeated retries can hurt the standing of your account with Stripe. Do not retry. Do not email a suspicious account because a fraudster who created it would get the email. Check the account age and the billing name. Check for other declined cards and unusual usage. A person can ask an established customer to pay again through a hosted payment page. Lock the account and stop billing when the signals look bad.",
    faqs: [
      {
        question: "Does `fraudulent` Mean the Customer Did Something Wrong?",
        answer:
          "Not necessarily. It means the Stripe fraud checks flagged the transaction. The cardholder may be legitimate.",
      },
      {
        question: "Can I Just Retry the Charge Later?",
        answer:
          "No. A retry is unlikely to succeed. Repeated attempts can affect the risk standing of your account.",
      },
      {
        question: "Should I Email the Customer to Fix Their Card?",
        answer:
          "Only after you check that the account looks legitimate. Review a new account by hand first. Do the same for an account with other declined cards or unusual usage.",
      },
      {
        question: "Why Does Foxhound Not Send Its Normal Dunning Email for This Code?",
        answer:
          "Foxhound puts `fraudulent` in its fraud bucket. Foxhound never retries a charge in that bucket and sends the fraud email sequence in place of the normal one. That sequence asks the customer to update the payment method. It does not say why the payment failed.",
      },
      {
        question: "Is This the Same as a Chargeback?",
        answer:
          "No. A chargeback happens after a successful charge when the cardholder disputes it with the bank. Stripe blocks a `fraudulent` payment before the charge succeeds.",
      },
    ],
  },

  lost_card: {
    metaDescription:
      "lost_card means the cardholder reported the card lost and the bank closed it. Stop retrying, and ask your customer for a new card without saying why.",
    guide: "stripe-lost-card",
    meaning:
      'The cardholder reported this card lost. Stripe says "the payment was declined because the card is reported lost." The bank shut the card down. This is not a temporary hold or a balance problem. The block on that card number is permanent.',
    whyItHappens:
      "`lost_card` almost always appears on a renewal for a card that worked before. The customer lost a wallet and called the bank. The bank closed the card the same day. The customer usually still wants your product and has not yet updated the card number everywhere.",
    howToFix:
      "No. The bank closed the card for good and every retry on that card number will fail. Stop retrying at once. The cause is usually a lost wallet and not fraud on the account. Ask the customer for an updated card. Send a plain email that asks for a new payment method. Do not say the card was reported lost.",
    faqs: [
      {
        question: "Is `lost_card` a Sign of Fraud on the Account?",
        answer:
          "Usually not. The customer most often lost the physical card and reported it to the bank. That says nothing about the standing of the customer with you.",
      },
      {
        question: "Should I Keep Retrying the Same Card?",
        answer:
          "No. The bank closed that card number for good. Each retry fails and wastes a dunning attempt.",
      },
      {
        question: "What Should the Customer Email Say?",
        answer:
          "Keep it plain and calm. Ask the customer to add a new payment method to keep the subscription active. Do not give the reason for the decline.",
      },
      {
        question:
          "Does Foxhound Treat `lost_card` the Same as an Obvious Fraud Code Like `stolen_card`?",
        answer:
          "Yes for retries and automation. Both codes sit in the Foxhound fraud bucket with no automated retries and the fraud email sequence in place of the standard dunning sequence. The cause is usually harmless and calls for a plain message.",
      },
      {
        question: "Will the Subscription Cancel Automatically?",
        answer:
          "That depends on your dunning and cancellation settings. The decline code only tells you the card is dead.",
      },
    ],
  },

  stolen_card: {
    metaDescription:
      "stolen_card means the card was reported stolen and blocked for good. Stop all retries and check the account for fraud before you email anyone.",
    guide: "stripe-stolen-card",
    meaning:
      "The card on file was reported stolen. The issuing bank blocked it for good and no charge against it will succeed. A stolen card carries more risk than a lost card. The card number may be compromised. The subscription may also have been set up using a card that belongs to someone else.",
    whyItHappens:
      "Two different situations produce this code on a recurring charge. In the first a long-time customer had the card stolen and the bank shut it down. In the second someone created the subscription with a stolen card. The two call for opposite responses. Check the account before you contact anyone.",
    howToFix:
      "No. The issuing bank blocked the card for good. Stop all retries at once. Repeated attempts on a stolen card raise the risk of network penalties against your Stripe account. Check the account for fraud signals. Do not email a suspicious account. That address may not belong to the real cardholder. Ask an established customer to update the payment method the same way you would for a lost card.",
    faqs: [
      {
        question: "Should I Retry the Charge If I Think It Might Just Be a Mix-Up?",
        answer:
          "No. The bank blocked the card whatever the reason for the theft report. A retry will not succeed and can add risk to your merchant account.",
      },
      {
        question: "Is It Safe to Email the Customer Right Away?",
        answer:
          "Not before you check the account. The email address on file may not belong to the real cardholder if the subscription is new or shows other fraud signals.",
      },
      {
        question: "What Fraud Signals Should I Look for Before Reaching Out?",
        answer:
          "Look for a recently created account or a subscription that started shortly before the decline. Look for unusual usage or other declined cards on the account.",
      },
      {
        question: "How Does This Differ From `lost_card` in Terms of Risk?",
        answer:
          "Both leave the card blocked for good. A stolen card report carries a higher chance that the card details were compromised or the account is fraudulent. Take more care before you contact anyone.",
      },
      {
        question: "Does Foxhound Send Its Usual Payment-Failed Email for `stolen_card`?",
        answer:
          "No. `stolen_card` falls in the Foxhound fraud bucket. Foxhound never retries the charge and sends the fraud email sequence. That sequence asks the customer to update the payment method. It does not say why the payment failed.",
      },
    ],
  },

  pickup_card: {
    metaDescription:
      "pickup_card is a hard block, possibly because the card was reported lost or stolen. Stop retrying and check the account before you ask for a new card.",
    meaning:
      "The card network considers this card unsafe to use. Stripe says \"the customer can't use this card to make this payment (it's possible it was reported lost or stolen).\" `pickup_card` is a card network response code from in-person payments. It once told a payment terminal to keep the card. An online business has no card to retrieve.",
    whyItHappens:
      "This code is rare for an online SaaS business. On a recurring charge it usually means the same problem as `lost_card` or `stolen_card`. The card was reported to the network as compromised. Treat it as seriously as those two codes.",
    howToFix:
      "No. This is a hard block from the card network. Stop retrying the card at once. Repeated attempts can draw unwanted network attention to your merchant account. Check the account age and whether the subscription started shortly before the decline. Check whether other cards on file were declined. Ask a legitimate customer for a new payment method in a plain message. Do not email a new or suspicious account.",
    faqs: [
      {
        question:
          "Why Would an Online Subscription Business Ever See a Point-of-Sale Code Like This?",
        answer:
          "Card networks use the same response codes for in-person and online transactions. `pickup_card` is a network instruction tied to lost or stolen cards. It can appear on an online charge with no terminal involved.",
      },
      {
        question: "Is This More Serious Than a Typical Decline?",
        answer:
          "Yes. The network considers the card compromised enough to pull it from circulation in person. That is a strong signal online too.",
      },
      {
        question: "Can Support Just Tell the Customer to Retry With the Same Card?",
        answer: "No. The card will not work again. The customer needs a different payment method.",
      },
      {
        question: "Should This Trigger the Same Account Review as `stolen_card`?",
        answer:
          "Yes. Check the account age and the subscription timing before you contact the customer. Check for other declined cards too.",
      },
      {
        question: "Does the Foxhound Dunning Sequence Run for This Code?",
        answer:
          "Not the standard one. This code is in the fraud bucket. Foxhound never retries the charge and runs the fraud email sequence. That sequence asks the customer to update the payment method.",
      },
    ],
  },

  restricted_card: {
    metaDescription:
      "restricted_card means the bank limited this card, so it will keep failing. Stop retrying, check the account, and ask the customer for another card.",
    meaning:
      "The issuing bank placed a restriction on this card. Stripe says \"the customer can't use this card to make this payment (it's possible it was reported lost or stolen).\" `restricted_card` and `pickup_card` describe much the same situation. `pickup_card` is the network instruction to retrieve the card. `restricted_card` is the bank restricting the card from further use. This card will not work.",
    whyItHappens:
      "This code appears on recurring billing when a card that worked before has been reported lost or stolen. The bank may also restrict a card over a security concern or a compliance hold. The customer usually still wants the service.",
    howToFix:
      "No. This is a hard restriction from the issuer and not a temporary hold. The same card will keep failing. Stop retrying at once. Look at the account age and how recently the subscription started. Look for other declined cards and unusual usage. Ask the customer to add a new card in a plain message that does not accuse. Do not email a suspicious account.",
    faqs: [
      {
        question: "How Is `restricted_card` Different From `pickup_card`?",
        answer:
          "`pickup_card` is the network instruction tied to physical card retrieval. `restricted_card` is the issuer describing a restriction on the card. Both point to a card that will not work again.",
      },
      {
        question: "Can the Restriction Be Temporary?",
        answer:
          "It is possible. This code alone cannot tell you whether a restriction is temporary or permanent. Treat it as a hard stop and ask for a new payment method.",
      },
      {
        question: "Should I Check the Account Before Emailing the Customer?",
        answer:
          "Yes. Check the account age and the subscription start date. Check for other declined cards on file.",
      },
      {
        question: "Will Retrying With the Same Card Eventually Succeed?",
        answer:
          "No. The restriction comes from the issuing bank. Repeated attempts from your side will not clear it.",
      },
      {
        question: "Does Foxhound Run Its Usual Recovery Email for This Code?",
        answer:
          "No. `restricted_card` sits in the fraud bucket. Foxhound never retries the charge and sends the fraud email sequence in place of its usual recovery email.",
      },
    ],
  },

  security_violation: {
    metaDescription:
      "security_violation means the bank blocked the payment over a security concern. Don't retry rapidly. Ask your customer to update or verify their card.",
    meaning:
      'The issuing bank blocked this payment over a security concern. Stripe defines the code as "the card was declined for an unknown reason." Banks do not share the details behind most declines. This code generally means the bank believes it detected compromised card data or a fraudulent pattern. It is not a balance or limit problem.',
    whyItHappens:
      "`security_violation` can appear for reasons outside your control. The card number may have appeared in a data breach. The fraud model at the bank may have flagged the transaction pattern. The card may have been reissued recently. It is not usually a sign that you or the customer did anything wrong.",
    howToFix:
      "Generally no. This is a security block at the issuing bank and not a temporary condition like insufficient funds. An immediate retry on the same card is unlikely to succeed. Avoid rapid automated retries. Send a normal email that asks the customer to update or verify the payment method. This code does not need the fraud screening you would apply to a stolen or restricted card. The customer may need to contact the bank to clear the block.",
    faqs: [
      {
        question: "Does `security_violation` Mean My Customer Is Doing Something Wrong?",
        answer:
          "Not necessarily. It usually reflects security systems at the bank reacting to something about the card or the transaction. That can happen to a legitimate cardholder.",
      },
      {
        question: "Should I Retry the Charge Automatically?",
        answer:
          "No. An automatic retry on a bank security block rarely succeeds. It can reinforce the pattern that triggered the block.",
      },
      {
        question: "Can the Customer Fix This Themselves?",
        answer:
          "Often yes. The customer can contact the bank directly. You have no way to clear the block from the outside.",
      },
      {
        question: 'Is It Safe to Send the Customer a Normal "Update Your Card" Email?',
        answer:
          "Yes. This code does not carry the same account fraud risk as a stolen or restricted card. A plain request to verify or update the payment method is reasonable.",
      },
      {
        question:
          "Why Does Foxhound Still Classify This as Fraud Rather Than a Routine Soft Decline?",
        answer:
          "The code reflects a security block at the bank and not a temporary failure. Foxhound treats that as reason enough to never retry the charge. It sends the fraud email sequence in place of the standard one.",
      },
    ],
  },

  revocation_of_authorization: {
    metaDescription:
      "revocation_of_authorization means your customer told their bank to stop your recurring charges. Stop retrying and contact the customer directly.",
    guide: "stripe-revocation-of-authorization",
    meaning:
      'The cardholder told the bank to stop authorizing recurring charges from your business. Stripe defines the code as "the card was declined for an unknown reason." This is not a card problem or a balance problem. The card may still work everywhere else. It will not work for you.',
    whyItHappens:
      "This code shows up almost only in subscription billing. Customers use this route when they want the charges to stop. Some could not cancel through your product or did not know how. Others decided the bank was faster. It is a strong signal of intent to stop paying.",
    howToFix:
      "No. The cardholder told the bank to block recurring charges from your business. More retries or workarounds create real chargeback risk and ignore a direct instruction from the customer. Stop automated retries and contact the customer directly. Find out why the customer revoked authorization. A customer who wants to continue must give you a fresh payment method and a new authorization. Treat the account as churned and stop billing if the customer does not want to continue.",
    faqs: [
      {
        question: "Does `revocation_of_authorization` Mean the Card Is Broken?",
        answer:
          "No. The card can still work everywhere else. The cardholder told the bank to block charges from your business.",
      },
      {
        question: "Why Would a Customer Do This Instead of Canceling Through My Product?",
        answer:
          "Often the customer could not find a cancellation flow or did not trust it. Some find a call to the bank faster or more reliable than your app.",
      },
      {
        question: "Does Foxhound Automatically Stop Retrying When It Sees This Code?",
        answer:
          "Yes. The Foxhound classifier gives `revocation_of_authorization` its own handling with no automatic retry and no multi-step dunning sequence. The customer gets one respectful email with a choice. The customer can cancel and let the subscription end or add a fresh payment method to keep it.",
      },
      {
        question: "What Is the Risk of Retrying Anyway?",
        answer:
          "The risk is real chargeback exposure. The customer has already gone to the bank once about this. Another charge after an explicit revocation is likely to produce a dispute.",
      },
      {
        question: "What Should I Do When I See This Code?",
        answer:
          "Stop automated billing on the account and contact the customer directly. Ask whether the customer wants to continue. Collect a fresh payment method and a new authorization if so.",
      },
    ],
  },

  do_not_try_again: {
    metaDescription:
      "do_not_try_again means the card network says not to retry this charge. Stripe has deprecated the code. Ask your customer for another payment method.",
    guide: "stripe-do-not-try-again",
    meaning:
      'The card network attached an instruction to this decline that says not to try the charge again. Stripe defines the code as "the card was declined for an unknown reason." Stripe marks this code as deprecated. The network does not disclose the exact reason to you. Treat the decline as permanent.',
    whyItHappens:
      "The specific cause behind this code is not shown. On recurring billing it typically appears on a renewal. The network has decided that further attempts on this card and transaction should stop. The reasons are internal to its own risk or compliance systems.",
    howToFix:
      "No. The network told you not to retry. Do not schedule manual retries against the same card for this transaction. Contact the customer directly and ask for another payment method.",
    faqs: [
      {
        question: "Does Stripe Explain What Triggered a `do_not_try_again` Decline?",
        answer:
          "No. The Stripe definition is generic. The code name is the network instruction not to attempt the charge again.",
      },
      {
        question: "Does Foxhound Automatically Stop Retrying This Code?",
        answer:
          "Yes. The Foxhound classifier places `do_not_try_again` in its fraud and hard-decline bucket. No automatic retry and no background attempt runs against it.",
      },
      {
        question: "Is There Anything a Merchant Still Needs to Do Manually for This Code?",
        answer:
          "Not for the automated retry risk. Foxhound already blocks it. Direct outreach for a new payment method tends to resolve it faster than the email sequence.",
      },
      {
        question: "Is This the Same as a Card Being Reported Lost or Stolen?",
        answer:
          "Not necessarily. It is a network instruction not to retry. Several causes can sit behind it and you are not shown which one.",
      },
      {
        question: "Will Repeated Automatic Retries Against This Code Cause Problems?",
        answer:
          "They can. A retry after the network says stop can draw the same penalties as a retry on any other hard-blocked card.",
      },
    ],
  },
};
