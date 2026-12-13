---
title: "Look Up a Stripe Decline Code"
slug: "look-up-a-stripe-decline-code"
excerpt: "Stripe prints decline codes with underscores. The library uses hyphens. Here is where to find the code and how to open the right page."
author: "Foxhound"
tags: ["decline-codes"]
featured: false
description: "Stripe prints decline codes with underscores. The library uses hyphens. Here is where to find the code and how to open the right page."
---

A failed charge in Stripe carries a decline code: `insufficient_funds`, `expired_card`, `do_not_honor`. The [decline code library](/decline-codes) has a page for each major code. The addresses use hyphens (`/decline-codes/insufficient-funds`) because that is the usual shape of a URL. The search box on that page takes either form, and it takes a phrase such as "expired card".

[How the codes are grouped](/blog/stripe-decline-codes) explains the categories. This is how to get from a code you are staring at to the page that says what to do.

## Where the code appears

On a PaymentIntent or a Charge, the card error's `decline_code` is the specific reason, and `code` is often the broader `card_declined`. Use `decline_code` when both are present. `card_declined` only tells you the card was declined.

On an Invoice, open the failed charge and read the same field. The Invoice's own status will say the payment failed. It will not always repeat the bank's reason.

In the Dashboard, the payment's detail page shows the decline reason in words and, in the logs or the API response, the code with underscores. Copy the code, not the sentence. "The card has insufficient funds" and `insufficient_funds` are the same fact. The code is what the library indexes.

## Search, then read the category

Paste the code into the search on [the decline code library](/decline-codes). `insufficient_funds` and `insufficient-funds` land on the same card. Press Enter when one code matches and the page opens.

If you only have a phrase, type that. "do not honor" finds `do_not_honor`. A word that appears in several names, such as "card", will leave a short list. Pick the code that matches the Dashboard, rather than the first card.

On the code page, the category is the part that decides the next step:

- Soft and network declines can be retried.
- An expired card needs a new card, not another charge on the old one.
- Fraud and security declines are not retried.
- A revoked authorization is a stop. One note, then you leave the customer alone.
- An unclassified code is not retried, because the engine will not guess.

The page says which of those this code is. That is the sentence to trust, not a guess from the English name. `do_not_honor` sounds final and is still a soft decline. `do_not_try_again` is not.

## From the code to the email

Once you know the category, the words of the customer email follow from it. The [dunning email sequence generator](/tools/dunning-email-sequence) drafts a short sequence for that category. The timing, including whether a retry should happen before any email, is covered in [the dunning email sequence](/blog/dunning-email-sequence).

If the code you have is not in the library, Stripe has added codes over time and the page says when a code is unclassified. Treat an unknown code as unclassified: no silent retry, an email that does not invent a cause, and a card update link.
