-- Four public-tool guides. published_at is a display date, not a gate: a row with
-- published = 1 is live immediately, so these dates are 10 through 13 December 2026.
-- fix-a-confusing-stripe-statement-descriptor body sha256 88ef70692855a9ed6959b211cb4c7e2509a77fb2593bb2773af9863ab8f75cbd
INSERT INTO blog_posts (
  id, slug, title, excerpt, body, cover_image_url, cover_image_alt,
  published, published_at, created_at, updated_at, author, tags,
  og_title, og_description, canonical_url, og_image_url, og_image_alt,
  noindex, show_updated_at, show_published_at, featured, reading_minutes, trashed_at
) VALUES (
  'fix-a-confusing-stripe-statement-descriptor',
  'fix-a-confusing-stripe-statement-descriptor',
  'How to Fix a Confusing Stripe Statement Descriptor',
  'When customers do not recognize a charge, start from the line on the bank statement and the checker, not from a second copy of the character rules.',
  'The character rules for a Stripe statement descriptor are on [What a billing descriptor is](/blog/stripe-billing-descriptor). This page is what to do after a customer calls the bank about a charge they do not recognize. Use the [statement descriptor checker](/tools/statement-descriptor) on the text you actually sent, then change the setting that produced that line.

## Start from the bank, not the Dashboard

Write down the line in the customer''s bank app or on the paper statement. Issuers often print it in capitals, and some drop the end. The Stripe receipt is not that line.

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

A finalized invoice that collects automatically usually cannot be edited. To put a descriptor on a subscription invoice, set the subscription''s `collection_method` to `send_invoice`. You may also need `auto_advance` false on the invoice.

If the line customers see is already the name they know, and the checker is not failing a length or character check, the remaining unrecognized disputes are a letter problem, not a descriptor problem. The shape of that letter is in [how a rebuttal letter is structured](/blog/chargeback-rebuttal-letter).
',
  NULL, NULL,
  1, 1796904000000, 1796904000000, 1796904000000,
  'Foxhound',
  '["disputes"]',
  NULL,
  'When customers do not recognize a charge, start from the line on the bank statement and the checker, not from a second copy of the character rules.',
  NULL, NULL, NULL,
  0, 1, 1, 0, 2, NULL
);
--> statement-breakpoint
-- answer-a-stripe-subscription-canceled-dispute body sha256 e135f6a16d27ecc7abacbbec346ceacc9451a88548400763806250daa4a17b71
INSERT INTO blog_posts (
  id, slug, title, excerpt, body, cover_image_url, cover_image_alt,
  published, published_at, created_at, updated_at, author, tags,
  og_title, og_description, canonical_url, og_image_url, og_image_alt,
  noindex, show_updated_at, show_published_at, featured, reading_minutes, trashed_at
) VALUES (
  'answer-a-stripe-subscription-canceled-dispute',
  'answer-a-stripe-subscription-canceled-dispute',
  'How to Answer a Stripe subscription_canceled Dispute',
  'The cardholder says they canceled before the charge. Here is the letter, the evidence fields, and the records that belong in each one.',
  '`subscription_canceled` means the cardholder told their bank the subscription was canceled before this charge. Your job is to show whether a cancellation exists, when it arrived, and whether the customer kept using the product after the date they claim. The general shape of a rebuttal is in [how to write a chargeback rebuttal letter](/blog/chargeback-rebuttal-letter). This is that second paragraph, for this reason only.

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

Do not argue that the customer should have read the terms more carefully, and do not describe your cancellation flow in general. The analyst has a stack of these. The date of this customer''s request, or the absence of one, is the argument.

Do not claim an address check or a security-code match unless the charge record says so. Those belong on a fraudulent dispute, not on this one.

If you want the letter filled from the dispute Stripe already opened, rather than from blanks, that is the disputes product: Foxhound drafts the evidence from the charge and the history, and a person approves it before it is submitted. The generator on this site stays a template either way.
',
  NULL, NULL,
  1, 1796990400000, 1796990400000, 1796990400000,
  'Foxhound',
  '["disputes"]',
  NULL,
  'The cardholder says they canceled before the charge. Here is the letter, the evidence fields, and the records that belong in each one.',
  NULL, NULL, NULL,
  0, 1, 1, 0, 3, NULL
);
--> statement-breakpoint
-- dunning-emails-for-each-decline-category body sha256 987030580fec00254dab1fe23df5bb92cbc42bb74d6f74fa558608fe90571073
INSERT INTO blog_posts (
  id, slug, title, excerpt, body, cover_image_url, cover_image_alt,
  published, published_at, created_at, updated_at, author, tags,
  og_title, og_description, canonical_url, og_image_url, og_image_alt,
  noindex, show_updated_at, show_published_at, featured, reading_minutes, trashed_at
) VALUES (
  'dunning-emails-for-each-decline-category',
  'dunning-emails-for-each-decline-category',
  'Dunning Emails for Each Stripe Decline Category',
  'The words in a failed-payment email depend on the decline. Soft, network, expired, fraud, revoked, and unclassified are not the same note.',
  '[When to send a dunning email](/blog/dunning-email-sequence) decides whether a note goes out at all. The words, once you are sending, are a different choice, and they are not the same for every decline. The six categories below are the ones on the [decline code pages](/decline-codes) and in the [dunning email sequence generator](/tools/dunning-email-sequence).

The generator''s day names are the schedule''s step names, so `email_day3` stays Day 3 even when that step is 48 hours out. The sentences are templates, with `[customer name]`, `[amount]`, and `[update link]` left for you.

## One situation, six notes

**Soft decline.** Say that the payment did not go through, and give the update link. Do not call it a temporary hold. `insufficient_funds` means the card could not cover the charge, and Stripe''s next step is another payment method. `generic_decline` can be the issuer or a Radar block. Neither fact belongs in the email as a guess.

**Network error.** The connection to the bank failed. The card may be fine. Offer a new card as a choice, not as the only way forward.

**Expired card.** The card on file has expired. Say that, and put the update link in the first email. Do not tell the customer you will retry the same card. A later retry in Foxhound''s schedule runs only after the card number or the expiry has changed.

**Fraud and security codes.** Do not tell the customer the payment was flagged, or that the card was lost or stolen. Stripe''s instruction for `fraudulent`, `lost_card`, and `stolen_card` is to present the failure the way you would for `generic_decline`: the payment did not go through, with a way to use a different card.

**Revoked authorization.** One email, not a chase. Stripe''s public next step is that the customer contacts their bank. Do not write that they revoked the charge. Offer a different card only as a choice.

**Unclassified.** These codes are not in one of the named buckets. That is not the same as "the bank gave no reason." `incorrect_cvc` and `card_velocity_exceeded` sit here and still have a cause on Stripe''s list. The email should not invent one. If the code is not in the library at all, read [Stripe''s decline codes](https://docs.stripe.com/declines/codes) before you decide it cannot be retried.

## What stays the same

Every note uses the customer''s name, states the amount, and has one link. None of them mention the decline code. `insufficient_funds` is a useful fact for you and a useless one for the customer.

The later emails say that you already wrote. They do not pretend to be the first note. The last one is still about the same payment. It does not need a new story.

A retry that succeeds should cancel an email that has not been sent. The generator''s note above the emails says when that category retries at all. If you send mail on a schedule that ignores the retries, you will email people whose payment already went through.

## Use the generator, then replace the brackets

Pick the company name, a tone (plain, warm, or direct), and the category. Copy the emails into your own tool, then replace the brackets. The tone changes the greeting and the ask. It does not change the facts, and it does not add a reason the category told you to leave out.

If you want the words in your own brand voice, written for the decline on a real failed payment, that is the recovery product. The generator does not call it. It does not see your customers.
',
  NULL, NULL,
  1, 1797076800000, 1797076800000, 1797076800000,
  'Foxhound',
  '["payment-recovery"]',
  NULL,
  'The words in a failed-payment email depend on the decline. Soft, network, expired, fraud, revoked, and unclassified are not the same note.',
  NULL, NULL, NULL,
  0, 1, 1, 0, 3, NULL
);
--> statement-breakpoint
-- look-up-a-stripe-decline-code body sha256 2f8170c21632c49755f24656cbc57680978c989b02952f27affbec47cd51fb2d
INSERT INTO blog_posts (
  id, slug, title, excerpt, body, cover_image_url, cover_image_alt,
  published, published_at, created_at, updated_at, author, tags,
  og_title, og_description, canonical_url, og_image_url, og_image_alt,
  noindex, show_updated_at, show_published_at, featured, reading_minutes, trashed_at
) VALUES (
  'look-up-a-stripe-decline-code',
  'look-up-a-stripe-decline-code',
  'Look Up a Stripe Decline Code',
  'decline_code is not the same field as code. A code missing from this library is not a code the bank left unexplained.',
  'The [decline code library](/decline-codes) is Foxhound''s set of codes, grouped by what Foxhound does next. It is not Stripe''s full card list. Stripe''s current list, including codes this library does not have, is the [decline codes](https://docs.stripe.com/declines/codes) page. [How the codes are grouped](/blog/stripe-decline-codes) is the category guide. This page is how to read the field you copied, and what not to assume when the code is missing here.

## decline_code, not code

On a PaymentIntent or a Charge, `code` is often `card_declined`. That only says the card was declined. `decline_code` is the specific reason, such as `insufficient_funds` or `expired_card`. Use `decline_code` when both are present.

On an Invoice, open the failed charge. The invoice status says the payment failed. It does not always repeat the bank''s reason. In the Dashboard, copy the code with underscores, not the sentence next to it.

The library''s addresses use hyphens (`/decline-codes/insufficient-funds`). The search box takes either form, and a phrase of at least two characters. One letter is ignored, so it does not match every code that contains that letter. Enter on a single match opens the page.

## A missing code is not "no reason"

If the code is not in the library, do not treat it as unclassified and do not tell the customer the bank gave no reason. Stripe''s list has a next step for codes this site does not page:

- `approve_with_id`: attempt the payment again. If it still fails, the customer contacts the issuer.
- `authentication_required`: the charge needs authentication such as 3D Secure, not a note that says the bank was silent.
- `incorrect_zip` and `invalid_account` are also on Stripe''s list and not in this library.

Some codes that are in the library still have a stated cause. `incorrect_cvc` means the security code was wrong. `card_velocity_exceeded` means a limit on the card. Foxhound''s category says whether this product retries. It does not replace Stripe''s next step.

`do_not_try_again` and `try_again_later` are marked deprecated on Stripe''s list. If a charge still shows one of them, read that row, and prefer the current code on newer charges.

The words of a customer email, once you know you are sending one, are in the [dunning email sequence generator](/tools/dunning-email-sequence). When to send at all is in [the dunning email sequence](/blog/dunning-email-sequence). For `fraudulent`, `lost_card`, and `stolen_card`, Stripe says not to tell the customer the specific reason. Present the email the way you would for `generic_decline`.
',
  NULL, NULL,
  1, 1797163200000, 1797163200000, 1797163200000,
  'Foxhound',
  '["decline-codes"]',
  NULL,
  'decline_code is not the same field as code. A code missing from this library is not a code the bank left unexplained.',
  NULL, NULL, NULL,
  0, 1, 1, 0, 2, NULL
);
--> statement-breakpoint
INSERT INTO blog_post_links (id, source_id, target_id, position, created_at)
SELECT 'link-stripe-billing-descriptor-to-fix-a-confusing-stripe-statement-descriptor', src.id, tgt.id, 100, 1797163200000
FROM blog_posts src
JOIN blog_posts tgt ON tgt.slug = 'fix-a-confusing-stripe-statement-descriptor'
WHERE src.slug = 'stripe-billing-descriptor'
  AND NOT EXISTS (
    SELECT 1 FROM blog_post_links existing
    WHERE existing.source_id = src.id AND existing.target_id = tgt.id
  );
--> statement-breakpoint
INSERT INTO blog_post_links (id, source_id, target_id, position, created_at)
SELECT 'link-fix-a-confusing-stripe-statement-descriptor-to-stripe-billing-descriptor', src.id, tgt.id, 100, 1797163200000
FROM blog_posts src
JOIN blog_posts tgt ON tgt.slug = 'stripe-billing-descriptor'
WHERE src.slug = 'fix-a-confusing-stripe-statement-descriptor'
  AND NOT EXISTS (
    SELECT 1 FROM blog_post_links existing
    WHERE existing.source_id = src.id AND existing.target_id = tgt.id
  );
--> statement-breakpoint
INSERT INTO blog_post_links (id, source_id, target_id, position, created_at)
SELECT 'link-chargeback-rebuttal-letter-to-answer-a-stripe-subscription-canceled-dispute', src.id, tgt.id, 100, 1797163200000
FROM blog_posts src
JOIN blog_posts tgt ON tgt.slug = 'answer-a-stripe-subscription-canceled-dispute'
WHERE src.slug = 'chargeback-rebuttal-letter'
  AND NOT EXISTS (
    SELECT 1 FROM blog_post_links existing
    WHERE existing.source_id = src.id AND existing.target_id = tgt.id
  );
--> statement-breakpoint
INSERT INTO blog_post_links (id, source_id, target_id, position, created_at)
SELECT 'link-answer-a-stripe-subscription-canceled-dispute-to-chargeback-rebuttal-letter', src.id, tgt.id, 100, 1797163200000
FROM blog_posts src
JOIN blog_posts tgt ON tgt.slug = 'chargeback-rebuttal-letter'
WHERE src.slug = 'answer-a-stripe-subscription-canceled-dispute'
  AND NOT EXISTS (
    SELECT 1 FROM blog_post_links existing
    WHERE existing.source_id = src.id AND existing.target_id = tgt.id
  );
--> statement-breakpoint
INSERT INTO blog_post_links (id, source_id, target_id, position, created_at)
SELECT 'link-dunning-email-sequence-to-dunning-emails-for-each-decline-category', src.id, tgt.id, 100, 1797163200000
FROM blog_posts src
JOIN blog_posts tgt ON tgt.slug = 'dunning-emails-for-each-decline-category'
WHERE src.slug = 'dunning-email-sequence'
  AND NOT EXISTS (
    SELECT 1 FROM blog_post_links existing
    WHERE existing.source_id = src.id AND existing.target_id = tgt.id
  );
--> statement-breakpoint
INSERT INTO blog_post_links (id, source_id, target_id, position, created_at)
SELECT 'link-dunning-emails-for-each-decline-category-to-dunning-email-sequence', src.id, tgt.id, 100, 1797163200000
FROM blog_posts src
JOIN blog_posts tgt ON tgt.slug = 'dunning-email-sequence'
WHERE src.slug = 'dunning-emails-for-each-decline-category'
  AND NOT EXISTS (
    SELECT 1 FROM blog_post_links existing
    WHERE existing.source_id = src.id AND existing.target_id = tgt.id
  );
--> statement-breakpoint
INSERT INTO blog_post_links (id, source_id, target_id, position, created_at)
SELECT 'link-stripe-decline-codes-to-look-up-a-stripe-decline-code', src.id, tgt.id, 100, 1797163200000
FROM blog_posts src
JOIN blog_posts tgt ON tgt.slug = 'look-up-a-stripe-decline-code'
WHERE src.slug = 'stripe-decline-codes'
  AND NOT EXISTS (
    SELECT 1 FROM blog_post_links existing
    WHERE existing.source_id = src.id AND existing.target_id = tgt.id
  );
--> statement-breakpoint
INSERT INTO blog_post_links (id, source_id, target_id, position, created_at)
SELECT 'link-look-up-a-stripe-decline-code-to-stripe-decline-codes', src.id, tgt.id, 100, 1797163200000
FROM blog_posts src
JOIN blog_posts tgt ON tgt.slug = 'stripe-decline-codes'
WHERE src.slug = 'look-up-a-stripe-decline-code'
  AND NOT EXISTS (
    SELECT 1 FROM blog_post_links existing
    WHERE existing.source_id = src.id AND existing.target_id = tgt.id
  );
