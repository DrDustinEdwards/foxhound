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

Answering in Foxhound: open a dispute and choose Capture evidence. Capture your pages, then click Add to dispute. Foxhound puts the files on that dispute.

Your captures stay on your computer until you remove them. Foxhound receives a file only when you add it to a dispute.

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

- **Data to tick on the Privacy tab** (Chrome counts data kept only on the computer):
  - **Personally identifiable information:** the customer name on a dispute, or what the merchant types to name one.
  - **Financial and payment information:** the amount, reason, and deadline of the dispute.
  - **Web history:** the address, title, and time of each page the merchant captures, and of no other page.
  - **Website content:** the pictures the merchant takes, with the notes they add.
  - **Personal communications:** the emails and chats a merchant chooses to capture.
- **Where it is kept:** on the computer of the merchant. "Remove" deletes a picture, "Remove dispute" deletes a dispute with its pictures and files, and removing the extension deletes everything.
- **Who receives it:** no one, until the merchant adds files to a dispute in Foxhound.
- **Not sold, not used for anything but the dispute, not used for credit decisions.**
- **Policy URL:** https://foxhoundapp.com/privacy.

## Before the first submission

- A developer account for Foxing LLC, with its contact email verified and 2-Step Verification on.
- At least one 1280 by 800 screenshot, and the 440 by 280 promotional tile.
