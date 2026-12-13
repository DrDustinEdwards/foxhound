---
title: "Look Up a Stripe Decline Code"
slug: "look-up-a-stripe-decline-code"
excerpt: "decline_code is not the same field as code. A code missing from this library is not a code the bank left unexplained."
author: "Foxhound"
tags: ["decline-codes"]
featured: false
description: "decline_code is not the same field as code. A code missing from this library is not a code the bank left unexplained."
---

The [decline code library](/decline-codes) is Foxhound's set of codes, grouped by what Foxhound does next. It is not Stripe's full card list. Stripe's current list, including codes this library does not have, is the [decline codes](https://docs.stripe.com/declines/codes) page. [How the codes are grouped](/blog/stripe-decline-codes) is the category guide. This page is how to read the field you copied, and what not to assume when the code is missing here.

## decline_code, not code

On a PaymentIntent or a Charge, `code` is often `card_declined`. That only says the card was declined. `decline_code` is the specific reason, such as `insufficient_funds` or `expired_card`. Use `decline_code` when both are present.

On an Invoice, open the failed charge. The invoice status says the payment failed. It does not always repeat the bank's reason. In the Dashboard, copy the code with underscores, not the sentence next to it.

The library's addresses use hyphens (`/decline-codes/insufficient-funds`). The search box takes either form, and a phrase of at least two characters. One letter is ignored, so it does not match every code that contains that letter. Enter on a single match opens the page.

## A missing code is not "no reason"

If the code is not in the library, do not treat it as unclassified and do not tell the customer the bank gave no reason. Stripe's list has a next step for codes this site does not page:

- `approve_with_id`: attempt the payment again. If it still fails, the customer contacts the issuer.
- `authentication_required`: the charge needs authentication such as 3D Secure, not a note that says the bank was silent.
- `incorrect_zip` and `invalid_account` are also on Stripe's list and not in this library.

Some codes that are in the library still have a stated cause. `incorrect_cvc` means the security code was wrong. `card_velocity_exceeded` means a limit on the card. Foxhound's category says whether this product retries. It does not replace Stripe's next step.

`do_not_try_again` and `try_again_later` are marked deprecated on Stripe's list. If a charge still shows one of them, read that row, and prefer the current code on newer charges.

The words of a customer email, once you know you are sending one, are in the [dunning email sequence generator](/tools/dunning-email-sequence). When to send at all is in [the dunning email sequence](/blog/dunning-email-sequence). For `fraudulent`, `lost_card`, and `stolen_card`, Stripe says not to tell the customer the specific reason. Present the email the way you would for `generic_decline`.
