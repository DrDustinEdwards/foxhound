/** Stripe card codes in the words of docs.stripe.com/declines/codes: the ones with no page on foxhoundapp.com, and no_action_taken. The codes only a card reader returns are left out. */
export const MORE_CODES: {
  code: string;
  displayName: string;
  meaning: string;
  howToFix: string;
}[] = [
  {
    code: "approve_with_id",
    displayName: "Approve With ID",
    meaning: "The bank could not authorize the payment.",
    howToFix:
      "Yes. Try the payment again. If it still fails, the customer needs to contact the bank.",
  },
  {
    code: "authentication_not_handled",
    displayName: "Authentication Not Handled",
    meaning:
      "The bank asked the customer to confirm the payment, for example with 3D Secure. The customer went on without that step, so the bank declined it again.",
    howToFix: "No. Send the customer to a page where they can confirm the payment.",
  },
  {
    code: "authentication_required",
    displayName: "Authentication Required",
    meaning:
      "The bank wants the customer to confirm the payment, for example with 3D Secure. On a renewal the customer is not there to confirm it.",
    howToFix:
      "No. Stripe does not retry this code by itself. The customer has to confirm the payment or use a different card. If the customer confirmed it and the bank still declined it, the customer needs to contact the bank.",
  },
  {
    code: "incorrect_address",
    displayName: "Incorrect Address",
    meaning: "The billing address does not match the one the bank has.",
    howToFix: "No. Ask the customer to enter the card again with the correct billing address.",
  },
  {
    code: "incorrect_zip",
    displayName: "Incorrect ZIP",
    meaning: "The postal code does not match the one the bank has.",
    howToFix: "No. Ask the customer to enter the card again with the correct billing postal code.",
  },
  {
    code: "invalid_account",
    displayName: "Invalid Account",
    meaning: "The card, or the account it is connected to, is not valid.",
    howToFix:
      "No. The customer needs to ask the bank if the card is working, or use a different card.",
  },
  {
    code: "invalid_amount",
    displayName: "Invalid Amount",
    meaning: "The amount is not valid, or it is more than the card allows.",
    howToFix:
      "No, not for the same amount. Check the amount first. If it is right, the customer needs to ask the bank if the card can pay that much, or use a different card.",
  },
  {
    code: "merchant_blacklist",
    displayName: "Merchant Blacklist",
    meaning: "The payment matches a value on the block list in your own Stripe account.",
    howToFix: "No. Check your block list in Stripe Radar if this customer should be able to pay.",
  },
  {
    code: "new_account_information_available",
    displayName: "New Account Information Available",
    meaning: "The card, or the account it is connected to, is not valid.",
    howToFix: "No. Ask the customer for new card details, or to contact the bank.",
  },
  {
    code: "no_action_taken",
    displayName: "No Action Taken",
    meaning: "The bank declined the card and gave no reason.",
    howToFix: "No. The customer needs to contact the bank, or use a different card.",
  },
  {
    code: "not_permitted",
    displayName: "Not Permitted",
    meaning: "The bank does not permit this payment.",
    howToFix: "No. The customer needs to contact the bank, or use a different card.",
  },
  {
    code: "revocation_of_all_authorizations",
    displayName: "Revocation of All Authorizations",
    meaning:
      "The bank declined the card and gave no reason. The name of the code says that the customer withdrew permission for charges to this card.",
    howToFix:
      "No. Stripe does not retry this code by itself. Contact the customer before you charge them again.",
  },
  {
    code: "service_not_allowed",
    displayName: "Service Not Allowed",
    meaning: "The bank declined the card and gave no reason.",
    howToFix: "No. The customer needs to contact the bank, or use a different card.",
  },
  {
    code: "stop_payment_order",
    displayName: "Stop Payment Order",
    meaning:
      "The bank declined the card and gave no reason. The name of the code says that the customer asked the bank to stop this payment.",
    howToFix: "No. Contact the customer before you charge them again.",
  },
];
