---
title: "Dunning Emails for Each Stripe Decline Category"
slug: "dunning-emails-for-each-decline-category"
excerpt: "The words in a failed-payment email depend on the decline. Soft, network, expired, fraud, revoked, and unclassified are not the same note."
author: "Foxhound"
tags: ["payment-recovery"]
featured: false
description: "The words in a failed-payment email depend on the decline. Soft, network, expired, fraud, revoked, and unclassified are not the same note."
---

[When to send a dunning email](/blog/dunning-email-sequence) is a timing question: a soft decline should be retried before anyone is emailed, and an expired card should not be. This is the other half. Once you are sending, the sentence has to match the reason the bank gave you.

Foxhound sorts decline codes into six categories. The same six are on the [decline code pages](/decline-codes), and they are the categories in the [dunning email sequence generator](/tools/dunning-email-sequence). The generator's days are the email steps of that category's schedule. The sentences are templates, with `[customer name]`, `[amount]`, and `[update link]` left for you.

## One situation, six notes

**Soft decline.** The bank declined the charge and may allow it again. Say that the payment did not go through, that this is often temporary, and that the customer can update the card if they would rather not wait. Do not open with a threat to close the account.

**Network error.** The connection to the bank failed. The card may be fine. Say that, and offer a new card as a choice rather than as the only way forward. Emailing someone to "fix" a card because their bank was unreachable is how a correct retry turns into a support ticket.

**Expired card.** The card on file is expired. Retrying it will not collect the payment. Say that plainly, and put the update link in the first email.

**Suspected fraud.** The bank flagged the charge. Do not keep charging that card, and do not write as if the customer did something wrong. Tell them the bank stopped it, and that they can confirm the charge with the bank or use a different card.

**Revoked authorization.** The customer told the bank to stop. This is one email, not a sequence. Say that you will not charge them again. Offer a new card only as a choice if they did not mean to stop. Do not ask them to pay the failed invoice with the same card.

**Unclassified.** The bank did not say why. You cannot honestly promise a retry. Ask for an updated card, and do not invent a cause.

## What stays the same

Every note uses the customer's name, states the amount, and has one link. None of them mention the decline code. `insufficient_funds` is a useful fact for you and a useless one for the customer.

The later emails say that you already wrote. They do not pretend to be the first note. The last one is still about the same payment. It does not need a new story.

A retry that succeeds should cancel an email that has not been sent. The generator's note above the emails says when that category retries at all. If you send mail on a schedule that ignores the retries, you will email people whose payment already went through.

## Use the generator, then replace the brackets

Pick the company name, a tone (plain, warm, or direct), and the category. Copy the emails into your own tool, then replace the brackets. The tone changes the greeting and the ask. It does not change the facts. A warm note about a revoked authorization is still a note that says you will not charge them again.

If you want the words in your own brand voice, written for the decline on a real failed payment, that is the recovery product. The generator does not call it. It does not see your customers.
