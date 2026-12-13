---
title: "How to Fix a Confusing Stripe Statement Descriptor"
slug: "fix-a-confusing-stripe-statement-descriptor"
excerpt: "A descriptor customers do not recognize turns into an unrecognized-charge dispute. Repair the line one Stripe rule at a time."
author: "Foxhound"
tags: ["disputes"]
featured: false
description: "A descriptor customers do not recognize turns into an unrecognized-charge dispute. Repair the line one Stripe rule at a time."
---

A customer who does not recognize the text next to a charge calls the bank. The charge was real. The line on the statement was not. [What a billing descriptor is](/blog/stripe-billing-descriptor) covers the two Stripe settings. This is the repair, using the [statement descriptor checker](/tools/statement-descriptor).

## Write down the line the customer saw

Start from the bank app or the paper statement, not from the Stripe receipt. Issuers often print the line in capitals, and some drop characters. If you only have the value you typed into Stripe, paste that into the checker and treat the preview as the line you intend, then confirm it on a real statement later.

You need three strings, and you may only have the first:

- The statement descriptor, 5 to 22 characters, used when you do not set a prefix.
- The shortened prefix, 2 to 10 characters, for card charges.
- The dynamic suffix, if a charge sets one. Stripe joins them as the prefix, an asterisk, a space, and the suffix. `RUNCLUB` and `OCT MARATHON` become `RUNCLUB* OCT MARATHON`.

## Run each failed rule

Paste the three strings into the checker. It marks pass or fail. Fix the fails before you touch the wording.

**Length.** The statement descriptor is 5 to 22 characters. The prefix is 2 to 10. A suffix is checked on its own against 22, and again as part of the combined line. A suffix of 22 or fewer can still be cut if the prefix does not leave room. A suffix of 10 characters or fewer fits any valid prefix, because Stripe reserves at least that many.

**A letter.** Digits alone fail. The prefix and the suffix each need a letter when you use both.

**Latin characters, and the banned set.** Stick to Latin letters, digits, spaces, and simple punctuation. Stripe rejects `<`, `>`, `\`, `'`, `"`, and `*`. The asterisk in the preview is the separator Stripe inserts. You do not type it.

**The card prefix.** If you set no shortened prefix, Stripe uses the statement descriptor as the card prefix and keeps the first 10 characters. `ACME SOFTWARE` becomes `ACME SOFTW`, which is how a real brand turns into a string nobody knows. Set a prefix you would still recognize at 10 characters, or shorten the descriptor.

The checker does not call Stripe. A pass means the text meets the published rules. The issuer still chooses what to print.

## Make the line recognizable

A line can pass every rule and still cause a dispute. Stripe also says the descriptor should reflect your doing-business-as name, and that it should be more than a single common word or a bare website.

Use the name on the site the customer signed up at. A parent company, a holding company, or the name of a payment processor fails that test even when the character count is fine.

If you sell more than one product, put the brand in the prefix and the product or the invoice in the suffix. A customer with two subscriptions can then tell the charges apart. If you sell one thing, a static descriptor the customer already knows is enough, and you can leave the suffix empty.

## Put it on the account, then on a real card

In the Stripe Dashboard, the statement descriptor and the shortened prefix are on the account. A suffix is not an account setting. For a one-time card payment you set `statement_descriptor_suffix` on the PaymentIntent. You cannot set `statement_descriptor` on a card PaymentIntent.

Subscription charges are created by Stripe, so the suffix is not on the PaymentIntent. Set `statement_descriptor` on the Invoice or on the Product. Stripe checks the Invoice first, then the Product, then the account default.

After the charge, the Charge's `calculated_statement_descriptor` is what Stripe calculated. It is not what the bank printed. Make a small charge on a card you control and read the real statement. That is the line the checker was approximating.

If the line is already the one customers know and it passes the checker, you are done. If disputes still arrive with the reason unrecognized, the letter and the evidence fields are a different job: [how a rebuttal letter is structured](/blog/chargeback-rebuttal-letter).
