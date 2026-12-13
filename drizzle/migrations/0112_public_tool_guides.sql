-- Four public-tool guides. published_at is a display date, not a gate: a row with
-- published = 1 is live immediately, so these dates are 10 through 13 December 2026.
-- fix-a-confusing-stripe-statement-descriptor body sha256 014ac3b8571448a2af79e5bbfea9bf602579195c6f85bbb31af35483f0e6abf6
INSERT INTO blog_posts (
  id, slug, title, excerpt, body, cover_image_url, cover_image_alt,
  published, published_at, created_at, updated_at, author, tags,
  og_title, og_description, canonical_url, og_image_url, og_image_alt,
  noindex, show_updated_at, show_published_at, featured, reading_minutes, trashed_at
) VALUES (
  'fix-a-confusing-stripe-statement-descriptor',
  'fix-a-confusing-stripe-statement-descriptor',
  'How to Fix a Confusing Stripe Statement Descriptor',
  'A descriptor customers do not recognize turns into an unrecognized-charge dispute. Repair the line one Stripe rule at a time.',
  'A customer who does not recognize the text next to a charge calls the bank. The charge was real. The line on the statement was not. [What a billing descriptor is](/blog/stripe-billing-descriptor) covers the two Stripe settings. This is the repair, using the [statement descriptor checker](/tools/statement-descriptor).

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

**Latin characters, and the banned set.** Stick to Latin letters, digits, spaces, and simple punctuation. Stripe rejects `<`, `>`, `\`, `''`, `"`, and `*`. The asterisk in the preview is the separator Stripe inserts. You do not type it.

**The card prefix.** If you set no shortened prefix, Stripe uses the statement descriptor as the card prefix and keeps the first 10 characters. `ACME SOFTWARE` becomes `ACME SOFTW`, which is how a real brand turns into a string nobody knows. Set a prefix you would still recognize at 10 characters, or shorten the descriptor.

The checker does not call Stripe. A pass means the text meets the published rules. The issuer still chooses what to print.

## Make the line recognizable

A line can pass every rule and still cause a dispute. Stripe also says the descriptor should reflect your doing-business-as name, and that it should be more than a single common word or a bare website.

Use the name on the site the customer signed up at. A parent company, a holding company, or the name of a payment processor fails that test even when the character count is fine.

If you sell more than one product, put the brand in the prefix and the product or the invoice in the suffix. A customer with two subscriptions can then tell the charges apart. If you sell one thing, a static descriptor the customer already knows is enough, and you can leave the suffix empty.

## Put it on the account, then on a real card

In the Stripe Dashboard, the statement descriptor and the shortened prefix are on the account. A suffix is not an account setting. For a one-time card payment you set `statement_descriptor_suffix` on the PaymentIntent. You cannot set `statement_descriptor` on a card PaymentIntent.

Subscription charges are created by Stripe, so the suffix is not on the PaymentIntent. Set `statement_descriptor` on the Invoice or on the Product. Stripe checks the Invoice first, then the Product, then the account default.

After the charge, the Charge''s `calculated_statement_descriptor` is what Stripe calculated. It is not what the bank printed. Make a small charge on a card you control and read the real statement. That is the line the checker was approximating.

If the line is already the one customers know and it passes the checker, you are done. If disputes still arrive with the reason unrecognized, the letter and the evidence fields are a different job: [how a rebuttal letter is structured](/blog/chargeback-rebuttal-letter).
',
  NULL, NULL,
  1, 1796904000000, 1796904000000, 1796904000000,
  'Foxhound',
  '["disputes"]',
  NULL,
  'A descriptor customers do not recognize turns into an unrecognized-charge dispute. Repair the line one Stripe rule at a time.',
  NULL, NULL, NULL,
  0, 1, 1, 0, 3, NULL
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
-- dunning-emails-for-each-decline-category body sha256 26e76d9316febfad04dce3e3893d96c666a32b6658990e3eddcad369d0eb5063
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
  '[When to send a dunning email](/blog/dunning-email-sequence) is a timing question: a soft decline should be retried before anyone is emailed, and an expired card should not be. This is the other half. Once you are sending, the sentence has to match the reason the bank gave you.

Foxhound sorts decline codes into six categories. The same six are on the [decline code pages](/decline-codes), and they are the categories in the [dunning email sequence generator](/tools/dunning-email-sequence). The generator''s days are the email steps of that category''s schedule. The sentences are templates, with `[customer name]`, `[amount]`, and `[update link]` left for you.

## One situation, six notes

**Soft decline.** The bank declined the charge and may allow it again. Say that the payment did not go through, that this is often temporary, and that the customer can update the card if they would rather not wait. Do not open with a threat to close the account.

**Network error.** The connection to the bank failed. The card may be fine. Say that, and offer a new card as a choice rather than as the only way forward. Emailing someone to "fix" a card because their bank was unreachable is how a correct retry turns into a support ticket.

**Expired card.** The card on file is expired. Retrying it will not collect the payment. Say that plainly, and put the update link in the first email.

**Suspected fraud.** The bank flagged the charge. Do not keep charging that card, and do not write as if the customer did something wrong. Tell them the bank stopped it, and that they can confirm the charge with the bank or use a different card.

**Revoked authorization.** The customer told the bank to stop. This is one email, not a sequence. Say that you will not charge them again. Offer a new card only as a choice if they did not mean to stop. Do not ask them to pay the failed invoice with the same card.

**Unclassified.** The bank did not say why. You cannot honestly promise a retry. Ask for an updated card, and do not invent a cause.

## What stays the same

Every note uses the customer''s name, states the amount, and has one link. None of them mention the decline code. `insufficient_funds` is a useful fact for you and a useless one for the customer.

The later emails say that you already wrote. They do not pretend to be the first note. The last one is still about the same payment. It does not need a new story.

A retry that succeeds should cancel an email that has not been sent. The generator''s note above the emails says when that category retries at all. If you send mail on a schedule that ignores the retries, you will email people whose payment already went through.

## Use the generator, then replace the brackets

Pick the company name, a tone (plain, warm, or direct), and the category. Copy the emails into your own tool, then replace the brackets. The tone changes the greeting and the ask. It does not change the facts. A warm note about a revoked authorization is still a note that says you will not charge them again.

If you want the words in your own brand voice, written for the decline on a real failed payment, that is the recovery product. The generator does not call it. It does not see your customers.
',
  NULL, NULL,
  1, 1797076800000, 1797076800000, 1797076800000,
  'Foxhound',
  '["payment-recovery"]',
  NULL,
  'The words in a failed-payment email depend on the decline. Soft, network, expired, fraud, revoked, and unclassified are not the same note.',
  NULL, NULL, NULL,
  0, 1, 1, 0, 2, NULL
);
--> statement-breakpoint
-- look-up-a-stripe-decline-code body sha256 547989e6ab69d3fbb9fd3ce664c4fbfed1f7fbe2a08d1251bf71cd21fd20114a
INSERT INTO blog_posts (
  id, slug, title, excerpt, body, cover_image_url, cover_image_alt,
  published, published_at, created_at, updated_at, author, tags,
  og_title, og_description, canonical_url, og_image_url, og_image_alt,
  noindex, show_updated_at, show_published_at, featured, reading_minutes, trashed_at
) VALUES (
  'look-up-a-stripe-decline-code',
  'look-up-a-stripe-decline-code',
  'Look Up a Stripe Decline Code',
  'Stripe prints decline codes with underscores. The library uses hyphens. Here is where to find the code and how to open the right page.',
  'A failed charge in Stripe carries a decline code: `insufficient_funds`, `expired_card`, `do_not_honor`. The [decline code library](/decline-codes) has a page for each major code. The addresses use hyphens (`/decline-codes/insufficient-funds`) because that is the usual shape of a URL. The search box on that page takes either form, and it takes a phrase such as "expired card".

[How the codes are grouped](/blog/stripe-decline-codes) explains the categories. This is how to get from a code you are staring at to the page that says what to do.

## Where the code appears

On a PaymentIntent or a Charge, the card error''s `decline_code` is the specific reason, and `code` is often the broader `card_declined`. Use `decline_code` when both are present. `card_declined` only tells you the card was declined.

On an Invoice, open the failed charge and read the same field. The Invoice''s own status will say the payment failed. It will not always repeat the bank''s reason.

In the Dashboard, the payment''s detail page shows the decline reason in words and, in the logs or the API response, the code with underscores. Copy the code, not the sentence. "The card has insufficient funds" and `insufficient_funds` are the same fact. The code is what the library indexes.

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
',
  NULL, NULL,
  1, 1797163200000, 1797163200000, 1797163200000,
  'Foxhound',
  '["decline-codes"]',
  NULL,
  'Stripe prints decline codes with underscores. The library uses hyphens. Here is where to find the code and how to open the right page.',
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
