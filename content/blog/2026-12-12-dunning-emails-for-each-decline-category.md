---
title: "Dunning Emails for Each Stripe Decline Category"
slug: "dunning-emails-for-each-decline-category"
excerpt: "The words in a failed-payment email depend on the decline. Soft, network, expired, fraud, revoked, and unclassified are not the same note."
author: "Foxhound"
tags: ["payment-recovery"]
featured: false
description: "The words in a failed-payment email depend on the decline. Soft, network, expired, fraud, revoked, and unclassified are not the same note."
---

[When to send a dunning email](/blog/dunning-email-sequence) decides whether a note goes out at all. The words, once you are sending, are a different choice, and they are not the same for every decline. The six categories below are the ones on the [decline code pages](/decline-codes) and in the [dunning email sequence generator](/tools/dunning-email-sequence).

The generator's day names are the schedule's step names, so `email_day3` stays Day 3 even when that step is 48 hours out. The sentences are templates, with `[customer name]`, `[amount]`, and `[update link]` left for you.

## One situation, six notes

**Soft decline.** Say that the payment did not go through, and give the update link. Do not call it a temporary hold. `insufficient_funds` means the card could not cover the charge, and Stripe's next step is another payment method. `generic_decline` can be the issuer or a Radar block. Neither fact belongs in the email as a guess.

**Network error.** The connection to the bank failed. The card may be fine. Offer a new card as a choice, not as the only way forward.

**Expired card.** The card on file has expired. Say that, and put the update link in the first email. Do not tell the customer you will retry the same card. A later retry in Foxhound's schedule runs only after the card number or the expiry has changed.

**Fraud and security codes.** Do not tell the customer the payment was flagged, or that the card was lost or stolen. Stripe's instruction for `fraudulent`, `lost_card`, and `stolen_card` is to present the failure the way you would for `generic_decline`: the payment did not go through, with a way to use a different card.

**Revoked authorization.** One email, not a chase. Stripe's public next step is that the customer contacts their bank. Do not write that they revoked the charge. Offer a different card only as a choice.

**Unclassified.** These codes are not in one of the named buckets. That is not the same as "the bank gave no reason." `incorrect_cvc` and `card_velocity_exceeded` sit here and still have a cause on Stripe's list. The email should not invent one. If the code is not in the library at all, read [Stripe's decline codes](https://docs.stripe.com/declines/codes) before you decide it cannot be retried.

## What stays the same

Every note uses the customer's name, states the amount, and has one link. None of them mention the decline code. `insufficient_funds` is a useful fact for you and a useless one for the customer.

The later emails say that you already wrote. They do not pretend to be the first note. The last one is still about the same payment. It does not need a new story.

A retry that succeeds should cancel an email that has not been sent. The generator's note above the emails says when that category retries at all. If you send mail on a schedule that ignores the retries, you will email people whose payment already went through.

## Use the generator, then replace the brackets

Pick the company name, a tone (plain, warm, or direct), and the category. Copy the emails into your own tool, then replace the brackets. The tone changes the greeting and the ask. It does not change the facts, and it does not add a reason the category told you to leave out.

If you want the words in your own brand voice, written for the decline on a real failed payment, that is the recovery product. The generator does not call it. It does not see your customers.
