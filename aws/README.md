# Amazon SES for merchants' own sending domains

A merchant can send its customer emails from its own domain (Settings, Email). Foxhound still writes and renders every
email; SES only delivers the ones from a merchant's verified domain. All other mail stays on Cloudflare. Until the three
Worker secrets below are set, the settings page says the feature is not available yet and nothing else changes.

`ses-sending.json` is the whole AWS side: a configuration set, a rule that posts bounces and complaints to
`https://foxhoundapp.com/webhooks/ses` with a secret header, and one IAM user that can only create, read and delete
domain identities and send with that configuration set. The region is us-west-2, fixed in the template and in
`app/lib/email/constants.ts`.

## One-time setup

1. **Make the events secret.** Run `openssl rand -hex 32` and keep the value for steps 2 and 5.
2. **Launch the stack.** In the AWS console choose **US West (Oregon)**, then **CloudFormation**, **Create stack**,
   **With new resources**, **Upload a template file**, `aws/ses-sending.json`. Stack name `foxhound-ses-sending`,
   **EventsSecret** the value from step 1, **EventsUrl** as it is. Acknowledge the named IAM resources and submit.
   Undo: delete the stack.
3. **Leave the SES sandbox.** In **Amazon SES** (same region), **Account dashboard**, **View Get set up page**,
   **Request production access**. Mail type **Transactional**, website `https://foxhoundapp.com`. AWS first answers
   within 96 hours. Until it approves, SES delivers only to verified addresses, so wait before step 5.
   If AWS asks how the mail is used: Foxhound emails the customers of Stripe merchants about their own failed payments,
   expiring cards and canceled subscriptions; every email has one-click unsubscribe; bounces and complaints are
   suppressed automatically for all merchants.
4. **Make the access key.** **IAM**, **Users**, `foxhound-ses-sender`, **Security credentials**, **Create access key**,
   **Application running outside AWS**. Undo: deactivate or delete the key there.
5. **Set the Worker secrets.** Cloudflare dashboard, **Workers & Pages**, `foxhound`, **Settings**, **Variables and
   Secrets**, add three of type **Secret**, then deploy:
   - `SES_ACCESS_KEY_ID` and `SES_SECRET_ACCESS_KEY`: the key from step 4.
   - `SES_EVENTS_SECRET`: the value from step 1.

   Undo: delete any one of them; the feature turns itself off and that mail goes through Cloudflare again.

6. **Check it.** Add an address at a domain you control in Settings, Email, publish the record, press **Check now**
   until it says Verified (first the record is found, then SES confirms it), then **Send test email**: it should arrive from that address.

Leave Virtual Deliverability Manager's engagement tracking off in SES: it rewrites links and adds a pixel, and Foxhound
does its own tracking.

## Changing the events secret

Update the stack's **EventsSecret** and the Worker's `SES_EVENTS_SECRET` to the same new value. Between the two updates
`/webhooks/ses` answers 401, which EventBridge retries for 24 hours.
