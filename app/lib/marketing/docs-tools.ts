import { EVENT_LABELS, offeredEvents } from "~/lib/integrations/events";
import { LISTED } from "~/lib/integrations/listed";
import type { DocBlock, DocGuide, DocInline } from "~/lib/marketing/docs-content";

// The guides for tools a merchant connects: Slack's and Intercom's own pages (their stores ask for one), the helpdesks',
// and Zapier's. No page offers a guide until its tool's store has approved it (LISTED).

type Guide = Omit<DocGuide, "datePublished">;

const SETTINGS: DocInline = { link: "Settings, Integrations", to: "/settings/integrations" };

const READS_ONLY =
  "It only reads. Nothing in it can charge a card, email a customer, or answer a dispute.";

const makeKey = (name: string): DocInline[] => [
  "In ",
  SETTINGS,
  `, choose Create key and name it ${name}. The key is shown once.`,
];

const SLACK_GUIDE: Guide = {
  slug: "slack",
  title: "Slack",
  description:
    "Failed payments, recoveries, and disputes in a channel, and lookups with /foxhound.",
  metaDescription:
    "Get failed Stripe payments, recoveries, and disputes in a Slack channel, and look up a customer with the /foxhound command.",
  heading: "Foxhound in Slack",
  sections: [
    {
      heading: "Add it",
      body: [
        {
          kind: "steps",
          items: [
            ["In ", SETTINGS, ", choose Add to Slack. Only the account owner can."],
            "Choose the workspace and the channel, and allow it.",
            "Foxhound posts in the channel to say it is connected.",
          ],
        },
        "To use more than one channel, add each the same way.",
      ],
    },
    {
      heading: "What it posts",
      body: [
        {
          kind: "picture",
          src: "/slack-message.webp",
          alt: "Foxhound's message in Slack for a recovered $79 payment: its line runs from Failed through a card retry and an email to a green check on day 2.",
          width: 1326,
          height: 790,
        },
        "One message for each failed payment or dispute, with the customer, the amount, a link to it in Foxhound, and a line of its steps. The line fills in as each card retry and email runs. A recovery, a decided dispute, and a response that is almost due are also posted under it.",
        "When more than five payments fail within ten minutes, the rest share one message with their count and total.",
        "It also posts when a customer's card is about to expire or a canceled customer comes back.",
        {
          kind: "list",
          items: offeredEvents("slack").map((type) => EVENT_LABELS[type]),
        },
        {
          kind: "p",
          body: [
            "To change which, choose Events beside the channel in ",
            SETTINGS,
            ". Foxhound can post in any public channel you choose. For a private one, invite it with ",
            { code: "/invite @Foxhound" },
            " so its messages can fill in.",
          ],
        },
      ],
    },
    {
      heading: "The /foxhound command",
      body: [
        {
          kind: "table",
          label: "The /foxhound command",
          columns: ["Type", "See"],
          rows: [
            [
              [{ code: "/foxhound" }],
              "What was recovered this month, what is being recovered, and open disputes.",
            ],
            [
              [{ code: "/foxhound name@example.com" }],
              "One customer's failed payments, disputes, and expiring card.",
            ],
            [[{ code: "/foxhound help" }], "These instructions."],
          ],
        },
        "It works in a connected channel that is turned on, and only the person who typed it sees the answer. Anyone in the channel can use it, so connect a channel whose members may see your customers' payments.",
      ],
    },
    {
      heading: "What it can do",
      body: [
        `${READS_ONLY} Foxhound cannot read your Slack messages.`,
        {
          kind: "p",
          body: [
            "To stop it, choose Remove beside the channel in ",
            SETTINGS,
            ", or remove the app in Slack. See the ",
            { link: "privacy policy", to: "/privacy" },
            " and ",
            { link: "support", to: "/contact" },
            ".",
          ],
        },
      ],
    },
  ],
};

const CONNECT_INTERCOM = "https://foxhoundapp.com/settings/integrations/intercom";

const INTERCOM_GUIDE: Guide = {
  slug: "intercom",
  title: "Intercom",
  description: "A customer's failed payments and disputes beside the conversation.",
  metaDescription:
    "Install Foxhound in Intercom to see a customer's failed Stripe payments, disputes, and expiring card beside the conversation, and learn how to remove it.",
  heading: "Foxhound in Intercom",
  sections: [
    {
      heading: "Install it",
      body: [
        {
          kind: "steps",
          items: [
            [
              { link: "Sign in to Foxhound", to: "/login" },
              " as the account owner. If you have no account, ",
              { link: "create one", to: "/signup" },
              ".",
            ],
            "Connect your Stripe account to Foxhound. The card has no payments to show until you do.",
            [
              "Open ",
              { link: "Connect Intercom", to: CONNECT_INTERCOM },
              ". If your Intercom workspace is hosted in Europe or Australia, open ",
              { link: "Connect Intercom (Europe)", to: `${CONNECT_INTERCOM}?region=eu` },
              " or ",
              { link: "Connect Intercom (Australia)", to: `${CONNECT_INTERCOM}?region=au` },
              ".",
            ],
            "In Intercom, choose Authorize access. Foxhound then shows Intercom as connected.",
            "Open a conversation in your Intercom inbox. If Foxhound is not in the details panel, choose Edit apps at the bottom of the panel and add it.",
          ],
        },
      ],
    },
    {
      heading: "Use it",
      body: [
        "Open a conversation with a customer. Foxhound finds them by their email address and shows their failed payments, disputes, and any card that is about to expire.",
        {
          kind: "picture",
          src: "/intercom-card.webp",
          alt: "An Intercom conversation with Foxhound beside it: a declined $49 payment, its line of card retries and emails, the date of the next retry, and an earlier payment that was recovered.",
          width: 1420,
          height: 640,
        },
        {
          kind: "list",
          items: [
            "A payment being recovered has a line of its retries and emails. The date of the next step is below the line.",
            "A dispute shows the date its response is due.",
            "Choose any payment or dispute to open it in Foxhound.",
            "If the customer has none of these, the card says so.",
          ],
        },
        "The card only reads data. Nothing in it can charge a payment card, email a customer, or answer a dispute.",
      ],
    },
    {
      heading: "Remove it",
      body: [
        {
          kind: "steps",
          items: [
            ["In Foxhound, open ", SETTINGS, "."],
            "Choose Remove beside your Intercom workspace. This also uninstalls Foxhound from Intercom.",
          ],
        },
        "You can also uninstall Foxhound from the app settings in Intercom.",
      ],
    },
    {
      heading: "Cost and help",
      body: [
        {
          kind: "p",
          body: [
            "The Intercom app has no charge of its own. Foxhound charges a fee when it recovers a payment or wins a dispute. See ",
            { link: "pricing", to: "/pricing" },
            " and the ",
            { link: "privacy policy", to: "/privacy" },
            ". For help, ",
            { link: "contact support", to: "/contact" },
            ".",
          ],
        },
      ],
    },
  ],
};

const ZENDESK: { heading: string; body: DocBlock[] } = {
  heading: "Zendesk",
  body: [
    {
      kind: "steps",
      items: [
        makeKey("Zendesk"),
        "Install Foxhound from the Zendesk Marketplace and paste the key.",
        "Open a ticket. Foxhound is in the apps panel.",
      ],
    },
  ],
};

const HELPDESKS_GUIDE: Guide = {
  slug: "helpdesks",
  title: "Helpdesks",
  description: "A customer's failed payments and disputes beside their support ticket.",
  metaDescription:
    "Show a customer's failed Stripe payments, disputes, and expiring card beside their support ticket in your helpdesk.",
  heading: "Foxhound in Your Helpdesk",
  sections: [
    {
      heading: "What it shows",
      body: [
        `The failed payments, disputes, and expiring card of the person who wrote in, found by their email address, each with a link to it in Foxhound. ${READS_ONLY}`,
      ],
    },
    ...(LISTED.zendesk ? [ZENDESK] : []),
    {
      heading: "Gorgias",
      body: [
        {
          kind: "steps",
          items: [
            makeKey("Gorgias"),
            "In Gorgias, add an HTTP integration that runs when a ticket is created or updated, with the method GET and JSON as the response type.",
            [
              "Set the URL to ",
              {
                code: "https://foxhoundapp.com/api/v1/customers?email={{ticket.customer.email}}",
              },
              ".",
            ],
            [
              "Add a header named ",
              { code: "Authorization" },
              " with the value ",
              { code: "Bearer" },
              ", a space, and your key.",
            ],
            [
              "Open a ticket, edit the widgets, and drag ",
              { code: "lines" },
              " from the integration into the sidebar. Each has a title, a detail, and a url.",
            ],
          ],
        },
      ],
    },
    {
      heading: "Plain",
      body: [
        {
          kind: "steps",
          items: [
            makeKey("Plain"),
            [
              "In Plain, open Settings, Customer cards, and add a card titled Foxhound with the key ",
              { code: "foxhound" },
              " and a time to live of 300 seconds.",
            ],
            [
              "Set the URL to ",
              { code: "https://foxhoundapp.com/api/v1/cards/plain" },
              " and add an ",
              { code: "Authorization" },
              " header with the value ",
              { code: "Bearer" },
              ", a space, and your key.",
            ],
          ],
        },
      ],
    },
    {
      heading: "Another helpdesk",
      body: [
        {
          kind: "p",
          body: [
            "Any tool that can call an address with a header can show the same. See ",
            { link: "Integrations and Webhooks", to: "/docs/integrations" },
            ".",
          ],
        },
      ],
    },
  ],
};

const ZAPIER_GUIDE: Guide = {
  slug: "zapier",
  title: "Zapier",
  description: "Start a Zap from a failed payment, a recovery, or a dispute.",
  metaDescription:
    "Start a Zap when a Stripe payment fails or is recovered, a dispute opens or closes, or a card is about to expire.",
  heading: "Foxhound in Zapier",
  sections: [
    {
      heading: "Connect it",
      body: [
        {
          kind: "steps",
          items: [
            makeKey("Zapier"),
            "In Zapier, add Foxhound to a Zap and paste the key when it asks.",
            "Choose the trigger, or Find Customer to look someone up by email.",
          ],
        },
        "Foxhound tells Zapier as soon as something happens. Turning the Zap off stops it.",
        READS_ONLY,
      ],
    },
  ],
};

export const TOOL_GUIDES: Guide[] = [
  ...(LISTED.slack ? [SLACK_GUIDE] : []),
  ...(LISTED.intercom ? [INTERCOM_GUIDE] : []),
  HELPDESKS_GUIDE,
  ...(LISTED.zapier ? [ZAPIER_GUIDE] : []),
];

/** Guides a store's reviewer needs before it approves the tool: open at their own address, and offered nowhere. */
export const IN_REVIEW_GUIDES: Guide[] = LISTED.intercom ? [] : [INTERCOM_GUIDE];
