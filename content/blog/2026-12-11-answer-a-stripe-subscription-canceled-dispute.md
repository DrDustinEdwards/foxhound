---
title: "How to Answer a Stripe subscription_canceled Dispute"
slug: "answer-a-stripe-subscription-canceled-dispute"
excerpt: "The cardholder says they canceled before the charge. Here is the letter, the evidence fields, and the records that belong in each one."
author: "Foxhound"
tags: ["disputes"]
featured: false
description: "The cardholder says they canceled before the charge. Here is the letter, the evidence fields, and the records that belong in each one."
---

`subscription_canceled` means the cardholder told their bank the subscription was canceled before this charge. Your job is to show whether a cancellation exists, when it arrived, and whether the customer kept using the product after the date they claim. The general shape of a rebuttal is in [how to write a chargeback rebuttal letter](/blog/chargeback-rebuttal-letter). This is that second paragraph, for this reason only.

The [chargeback rebuttal letter generator](/tools/chargeback-rebuttal-letter) will draft the three paragraphs from fields you type. It is a template. It does not see your Stripe account. Replace every bracket with a record you have, and delete a sentence you cannot support.

## What the issuer is deciding

The analyst is not deciding whether your product is good. They are deciding whether the charge happened after a cancellation you had already accepted. Three records carry that:

1. The date of the charge, and the subscription period it covers.
2. Any cancellation request, with the date you received it. If there is none, say that you have none. Do not write "the customer never canceled" if a request is sitting in a support inbox.
3. Use of the product after the date the customer claims they canceled. Logins, content views, or API calls, with dates.

If the cancellation arrived before the charge and the period had already ended, this dispute is a weak one to fight. Say so to yourself before you write the letter. A short, accurate letter that loses is better than a letter that invents a timeline.

## The letter

Keep it to three short paragraphs.

The first states the charge: amount, date, product, customer, and the invoice or subscription id. You are contesting the dispute.

The second answers this reason code. One version, when you have no cancellation on file:

> We have no cancellation request from this customer before the charge on March 15, 2026. The customer accessed the product on March 18, 2026. The cancellation policy was shown at signup.

And one version when you do:

> A cancellation was received on March 20, 2026. This charge is for the period that started on March 1, before that request. Access on March 18 is in the activity log.

The third asks the issuer to resolve the dispute in your favor, and points at the fields below rather than repeating them.

## The Stripe evidence fields

Paste the letter into `uncategorized_text`. Then fill the fields that this reason actually uses:

- `cancellation_rebuttal`: whether a cancellation was received before the charge, and the date.
- `cancellation_policy_disclosure`: where the policy was shown before the customer subscribed. A sentence, plus the policy file if you have it.
- `access_activity_log`: use after the claimed cancellation date, with dates.
- `service_date`: the charge date, or the period the charge covers.
- `product_description`: what you sell, in the words the customer saw.
- `customer_communication`: the cancellation email or the ticket, if one exists. If the customer never wrote, do not invent a thread.

Stripe also accepts files. Attach the policy and the access export if they are the records the letter cites. Do not attach a folder of everything you have.

## What not to argue

Do not argue that the customer should have read the terms more carefully, and do not describe your cancellation flow in general. The analyst has a stack of these. The date of this customer's request, or the absence of one, is the argument.

Do not claim an address check or a security-code match unless the charge record says so. Those belong on a fraudulent dispute, not on this one.

If you want the letter filled from the dispute Stripe already opened, rather than from blanks, that is the disputes product: Foxhound drafts the evidence from the charge and the history, and a person approves it before it is submitted. The generator on this site stays a template either way.
