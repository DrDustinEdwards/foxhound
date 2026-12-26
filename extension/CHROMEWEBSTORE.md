# Chrome Web Store listing

Not published. Every upload needs a higher `version` in `manifest.json`. Zip the contents of `extension/dist` after `npm run build:extension`.

## Store listing

- **Name:** Foxhound Dispute Evidence
- **Category:** Tools
- **Language:** English (United States)
- **Summary:** Capture web pages as evidence for a Stripe dispute, and save them as one PDF or add them to Foxhound.

**Description**

Capture the pages that support your side of a Stripe dispute.

Click the Foxhound icon on any page to take a picture of it. Crop it to the part that matters, draw a box around the important line, and cover private details. Say what it shows, and add a note.

Choose the dispute reason to see which files help. Keep your refund and cancellation policies for every dispute.

Answering in Stripe: download one PDF within the Stripe file size limit and upload it with your response.

Answering in Foxhound: open a dispute, choose Capture evidence, and your files go onto that dispute.

Your captures stay on your computer until you download them or add them to a dispute.

Foxhound is not made by Stripe.

## Permissions

| Permission                                 | Why                                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `activeTab`                                | Takes a picture of the page, with its address and title, only when the merchant clicks the icon or presses its shortcut.  |
| `sidePanel`                                | Shows the captures and the file list for the dispute beside the page.                                                     |
| `externally_connectable` (foxhoundapp.com) | Lets a dispute page on foxhoundapp.com send the customer name, amount, reason, and deadline, and take the finished files. |

- **Single purpose:** Capture web pages as evidence for a payment dispute.
- **Remote code:** None.

## Privacy

- **Data handled:** website content (the pictures the merchant takes, with their addresses and titles) and the customer name, amount, reason, and deadline of the dispute.
- **Where it is kept:** on the computer of the merchant. "Remove" and "Remove dispute" delete it, and so does removing the extension.
- **Who receives it:** no one, until the merchant adds files to a dispute in Foxhound.
- **Not sold, not used for anything but the dispute, not used for credit decisions.**
- **Policy URL:** https://foxhoundapp.com/privacy. Add the extension to it before the first submission.

## Before the first submission

- A developer account for Foxing LLC, with its contact email verified.
- At least one 1280 by 800 screenshot, and the 440 by 280 promotional tile.
- The privacy policy section above.
