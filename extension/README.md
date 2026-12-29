# The Foxhound extension for Chrome, Edge, and Firefox

It captures web pages as evidence for a Stripe dispute, writes the cover letter, counts the days left, and looks up decline codes. It works alone, with one PDF to upload in Stripe, and with Foxhound, where the files go onto the dispute.

- `service-worker.ts` takes the picture when the merchant clicks the toolbar icon, opens the side panel (the sidebar in Firefox), and talks to the dispute page.
- `panel.tsx` is the side panel, and `open-case.tsx` is the chosen dispute in it. `editor.tsx` crops, boxes, and hides parts of a new picture. Saving keeps only the edited picture.
- `pages.ts` draws each capture as a printed page and fits the PDFs within Stripe's limit. `pdf.ts` writes the file.
- `letter.tsx` is the optional cover letter, `days-left.ts` puts the days to the first deadline on the toolbar icon, and `decline-codes.tsx` is the lookup. Their words come from the site: `app/lib/tools/` and `app/lib/decline-codes/`, and `more-codes.ts` has the codes with no page there.
- `site-link.ts` marks each link to foxhoundapp.com as coming from the Chrome, Edge, or Firefox extension.
- `store.ts` keeps everything in IndexedDB on the merchant's computer.
- What it shares with the site is in `app/lib/disputes/`: `capture-link.ts` (the messages), `evidence-needs.ts` (what each reason needs), and `evidence-files.ts` (the kinds). The page's half is `app/components/capture-evidence.tsx`, which uploads with its own signed-in session, so the extension never holds a login. `capture-port.ts` there opens the page's port. Firefox lets no page call an extension, so its build adds `page-link.ts`, a content script in Foxhound's own pages that joins the two.

## Build

`npm run build:extension` writes the store build to `extension/dist`.

`npm run build:extension -- --dev` also accepts a Foxhound on localhost and always has the id `cpmgpeaacdgiddkagiegehhnelimjmdi`. Load `extension/dist` at chrome://extensions with Developer mode on, and start the site with `CAPTURE_EXTENSION_ID=cpmgpeaacdgiddkagiegehhnelimjmdi npm run dev`.

`npm run build:extension -- --firefox` writes the Firefox build to `extension/dist-firefox`, with the manifest changed in `scripts/build-extension.mjs`. Load it at about:debugging#/runtime/this-firefox.

`test/extension-browser.test.ts` runs it in Chromium, and `test/extension-firefox.test.ts` in Firefox.

## Publish

`CHROMEWEBSTORE.md` has the listing, with what differs for Edge and Firefox. The extension is public at https://chromewebstore.google.com/detail/bhinlaiepojpnpdiloobgilmcmifiikj, and its id is the default of `CAPTURE_EXTENSION_ID` in `cloudflare.config.ts`.
