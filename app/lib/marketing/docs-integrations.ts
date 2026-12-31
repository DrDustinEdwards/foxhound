import type { DocGuide } from "~/lib/marketing/docs-content";
import { RETENTION_ACCOUNT_EVENTS_DAYS, RETENTION_DISPUTE_FILES_DAYS } from "~/lib/constants";
import { EVENT_LABELS, EVENT_TYPES } from "~/lib/integrations/events";

export const INTEGRATIONS_GUIDE: Omit<DocGuide, "datePublished"> = {
  slug: "integrations",
  title: "Integrations and Webhooks",
  description: "Send Foxhound's events to other tools, and read payments and disputes from them.",
  metaDescription:
    "Send failed payments, recoveries, and disputes from Foxhound to your own tools with signed webhooks, and look up a customer by email.",
  heading: "Integrations and Webhooks",
  sections: [
    {
      heading: "Add a webhook",
      body: [
        "Foxhound can post to an address of yours when something happens. Only the account owner can set one up.",
        {
          kind: "steps",
          items: [
            [
              "Open ",
              { link: "Settings, Integrations", to: "/settings/integrations" },
              " and choose Add webhook.",
            ],
            "Enter the address, starting with https://, and choose the events.",
            "Copy the signing secret. It is shown once.",
            "Choose Send test to check that your address answers.",
          ],
        },
      ],
    },
    {
      heading: "Events",
      body: [
        {
          kind: "table",
          label: "Events",
          columns: ["Event", "Type"],
          rows: EVENT_TYPES.map((type) => [EVENT_LABELS[type], [{ code: type }]]),
        },
        {
          kind: "p",
          body: [
            "Each is a JSON object with ",
            { code: "id" },
            ", ",
            { code: "type" },
            ", ",
            { code: "timestamp" },
            ", and ",
            { code: "data" },
            ". The data is the payment, dispute, card, or subscription as it stands when the event is sent: the amount, the customer, the Stripe ID, and a link to its page in Foxhound. Amounts are in the currency's smallest unit, as Stripe sends them, with the same amount written out.",
          ],
        },
      ],
    },
    {
      heading: "Check the signature",
      body: [
        {
          kind: "p",
          body: [
            "Webhooks are signed the ",
            { link: "Standard Webhooks", to: "https://www.standardwebhooks.com" },
            " way, so its libraries check them for you with your signing secret. The headers are ",
            { code: "webhook-id" },
            ", ",
            { code: "webhook-timestamp" },
            ", and ",
            { code: "webhook-signature" },
            ".",
          ],
        },
      ],
    },
    {
      heading: "Retries",
      body: [
        "Answer with any 2xx status within 10 seconds. Anything else is tried again, up to eight more times over about three days. A retry carries the same webhook-id, so use it to skip one you already have. Its data is as it stands when the retry is sent.",
        "When nothing has been accepted for five days, or your address answers 410, Foxhound turns the webhook off and emails you. You can turn it back on in Settings.",
        `Recent deliveries are listed in Settings, where you can send one again. Foxhound keeps events for ${RETENTION_ACCOUNT_EVENTS_DAYS} days.`,
      ],
    },
    {
      heading: "Read from your own code",
      body: [
        {
          kind: "p",
          body: [
            "Create an integration key in Settings and send it as ",
            { code: "Authorization: Bearer" },
            ". It reads payments and disputes with customer names and emails, so keep it on your server. It cannot charge a card, email a customer, or answer a dispute.",
          ],
        },
        {
          kind: "table",
          label: "Requests",
          columns: ["Request", "Answer"],
          rows: [
            [[{ code: "GET /api/v1/account" }], "The account the key belongs to."],
            [
              [{ code: "GET /api/v1/customers?email=" }],
              `One customer's failed payments, disputes, and expiring card. Disputes closed more than ${RETENTION_DISPUTE_FILES_DAYS} days ago are not found by email.`,
            ],
            [
              [{ code: "GET /api/v1/events/{type}/recent" }],
              "The last three of an event, in the shape a webhook sends. Add ?limit= for up to 20.",
            ],
            [
              [{ code: "POST /api/v1/webhooks" }],
              "Adds a webhook from a JSON body with url and events, and answers with its id and secret.",
            ],
            [[{ code: "DELETE /api/v1/webhooks/{id}" }], "Removes a webhook this key added."],
          ],
        },
      ],
    },
  ],
};
