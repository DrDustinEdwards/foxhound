---
title: "How to Fix a Confusing Stripe Statement Descriptor"
slug: "fix-a-confusing-stripe-statement-descriptor"
excerpt: "When customers do not recognize a charge, start from the line on the bank statement and the checker, not from a second copy of the character rules."
author: "Foxhound"
tags: ["disputes"]
featured: false
description: "When customers do not recognize a charge, start from the line on the bank statement and the checker, not from a second copy of the character rules."
---

The character rules for a Stripe statement descriptor are on [What a billing descriptor is](/blog/stripe-billing-descriptor). This page is what to do after a customer calls the bank about a charge they do not recognize. Use the [statement descriptor checker](/tools/statement-descriptor) on the text you actually sent, then change the setting that produced that line.

## Start from the bank, not the Dashboard

Write down the line in the customer's bank app or on the paper statement. Issuers often print it in capitals, and some drop the end. The Stripe receipt is not that line.

If you do not have a statement yet, paste the three values you have into the checker: the statement descriptor, the shortened prefix, and any dynamic suffix. The sample is cut at 22 characters. A warning on that page is not the same as a rejected API call. A suffix longer than 22 characters is rejected. A shorter suffix can still be cut on the combined line, and a suffix of 10 characters or fewer is the length Stripe says always fits.

The checker does not call Stripe, and it cannot tell whether the line is your doing-business-as name. A single common word such as payment fails on the page because Stripe requires more than one common term. Confirm the real line with a small charge on a card you control. After the charge, `calculated_statement_descriptor` is what Stripe calculated. The issuer still chooses what to print.

## Which setting produced the line

You may have only a statement descriptor, or a prefix plus a suffix. Stripe joins a prefix and a suffix as the prefix, an asterisk, a space, and the suffix. If you never set a shortened prefix, card charges use the statement descriptor as the prefix and keep the first 10 characters. That is how a readable brand becomes a fragment. Set a prefix you would still recognize at that length, and put the product in the suffix when you sell more than one thing.

For a one-time card payment, the suffix is `statement_descriptor_suffix` on the PaymentIntent. You cannot set `statement_descriptor` on a card PaymentIntent.

## Subscriptions

Stripe creates subscription charges itself, so the suffix is not on those PaymentIntents. The descriptor Stripe picks, in order, is:

1. The descriptor on the Invoice.
2. The first subscription item that has its own descriptor.
3. The default for that charge type.

A finalized invoice that collects automatically usually cannot be edited. To put a descriptor on a subscription invoice, set the subscription's `collection_method` to `send_invoice`. You may also need `auto_advance` false on the invoice.

If the line customers see is already the name they know, and the checker is not failing a length or character check, the remaining unrecognized disputes are a letter problem, not a descriptor problem. The shape of that letter is in [how a rebuttal letter is structured](/blog/chargeback-rebuttal-letter).
