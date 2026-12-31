# Chrome Web Store listing

Public since 2026-12-27: https://chromewebstore.google.com/detail/bhinlaiepojpnpdiloobgilmcmifiikj. The website field is `https://foxhoundapp.com/?via=chrome-store`. Every upload needs a higher `version` in `manifest.json`. Zip the contents of `extension/dist` after `npm run build:extension`.

## Store listing

- **Name:** Foxhound. The summary and the description carry the words people search for. Stripe does not allow its name in the name of another product (stripe.com/legal/marks).
- **Category:** Tools
- **Language:** English (United States)
- **Summary:** Capture evidence for Stripe disputes and chargebacks, write the cover letter, and look up Stripe decline codes.

**Description**

Capture the pages that support your side of a Stripe dispute or chargeback.

Click the Foxhound icon on any page to take a picture of it. Crop it to the part that matters, draw a box around the important line, and hide private details. Say what it shows, and add a note.

Choose the dispute reason to see which files help. Keep your refund and cancellation policies for every dispute.

Answering in Stripe: download one PDF within the Stripe file size limit and upload it with your response.

Answering in Foxhound: open a dispute and choose Capture evidence. Capture your pages, then click Add to dispute. Foxhound puts the files on that dispute.

Add a cover letter as the first page of the PDF. It starts from a template for the dispute reason, and you fill in the facts.

See the days left to respond on the Foxhound icon. Mark a dispute done when you have responded.

Look up a Stripe decline code. Read what it means and whether a retry can fix it, and copy a reply to send to the customer.

Your captures stay on your computer until you remove them. Foxhound receives a file only when you add it to a dispute.

Foxhound is not made by Stripe.

## Permissions

| Permission                                 | Why                                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `activeTab`                                | Takes a picture of the page, with its address and title, only when the merchant clicks the icon or presses its shortcut.  |
| `alarms`                                   | Updates the number of days left to respond on the icon as time passes. It sends no notifications.                         |
| `sidePanel`                                | Shows the captures and the file list for the dispute beside the page.                                                     |
| `externally_connectable` (foxhoundapp.com) | Lets a dispute page on foxhoundapp.com send the customer name, amount, reason, and deadline, and take the finished files. |

- **Single purpose:** Help a merchant respond to Stripe disputes and failed payments from the side panel.
- **Remote code:** None.

## Privacy

- **Data to tick on the Privacy tab** (Chrome counts data kept only on the computer):
  - **Personally identifiable information:** the customer name on a dispute, or what the merchant types to name one.
  - **Financial and payment information:** the amount, reason, and deadline of the dispute, and the cover letter a merchant writes.
  - **Web history:** the address, title, and time of each page the merchant captures, and of no other page.
  - **Website content:** the pictures the merchant takes, with the notes they add.
  - **Personal communications:** the emails and chats a merchant chooses to capture.
- **Where it is kept:** on the computer of the merchant. "Remove" deletes a picture, a picture never saved is deleted after 30 days, "Remove dispute" deletes a dispute with its pictures and files, and removing the extension deletes everything.
- **Who receives it:** no one, until the merchant adds files to a dispute in Foxhound.
- **Not sold, not used for anything but the dispute, not used for credit decisions.**
- **Policy URL:** https://foxhoundapp.com/privacy.

## Microsoft Edge Add-ons

The same zip. The listing text, permissions and privacy answers above apply. The website field is `https://foxhoundapp.com/?via=edge-store`, so signups from the listing are counted. It needs a Microsoft Partner Center developer account for Foxing LLC (no fee).

## Firefox Add-ons

Not submitted. It needs a Mozilla account for Foxing LLC, and signing in to submit needs two-step authentication.

- **File:** zip the contents of `extension/dist-firefox` after `npm run build:extension -- --firefox`. It takes the same `version` rule.
- **Source code:** Mozilla asks for it, because the build is bundled. Upload `git archive --format=zip HEAD`, and paste the build steps: "Node (the version in .nvmrc) and npm on Linux or macOS. Run `npm ci --allow-git=all` (six of our own packages come from our public GitHub repositories), then `npm run build:extension -- --firefox`. The result is in extension/dist-firefox."
- **Name, summary, description, and privacy policy:** as above.
- **Categories:** Other. **Website:** `https://foxhoundapp.com/?via=firefox-store`. **Support email:** support@foxhoundapp.com.
- **Data in the install prompt:** website content, browsing activity, and personal communications: the pictures a merchant adds to a dispute in Foxhound, the addresses of those pages, and the emails and chats in them.
- **Notes for the reviewer:** "Click the Foxhound icon on any web page. The sidebar opens with a picture of the page. Crop it, choose what it shows, and press Save. Press Add a Stripe dispute, choose a reason, and press Add dispute, then Download PDF. No account is needed. The content script runs only on foxhoundapp.com, where it passes messages between a signed-in merchant's dispute page and the extension. The innerHTML warnings are React's own code. sidePanel is Chrome's name for the sidebar and is not called in Firefox."

## Before the first submission

- A developer account for Foxing LLC, with its contact email verified and 2-Step Verification on.
- At least one 1280 by 800 screenshot, and the 440 by 280 promotional tile.
