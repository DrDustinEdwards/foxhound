import { titleCase } from "@drdustinedwards/site-helpers/text";

import { Icon, iconArrowRight } from "capsomer/react/icons";
import { ButtonLink, Link } from "capsomer/react/link";
import { HoundMark } from "~/components/hound-mark";
import { DisputeLine, MESSAGE_LINE_PAID, MessageLine } from "~/components/route-lines";
import { STRIPE_APP_LISTING_URL } from "~/lib/constants";
import { INTEGRATIONS_PATH } from "~/lib/integrations/directory";

import "~/home-shared.css";
import {
  BILLING_FAQ_PARTS,
  RECOVERY_FEE,
  DISPUTE_FEE,
  DISPUTE_FEE_CAP,
} from "~/lib/marketing/home-copy";

export function Arrow() {
  return <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />;
}

export const HOW_IT_WORKS: { title: string; body: React.ReactNode }[] = [
  {
    title: "Install It From Stripe",
    // The install is read and write, so the copy says where the writes are listed, not "read-only".
    body: (
      <>
        Add Foxhound from the{" "}
        <a href={STRIPE_APP_LISTING_URL} rel="external">
          Stripe App Marketplace
        </a>
        . Your Stripe Billing settings stay as they are.
      </>
    ),
  },
  {
    title: "Foxhound Goes After Each Failed Payment",
    // Not "timed to card network retry windows": the engine times its steps by decline category.
    body: (
      <>
        Each type of decline has its own <Link to="/product/recovery">sequence</Link>. It stops when
        the payment goes through.
      </>
    ),
  },
  {
    title: `You Pay ${RECOVERY_FEE} of What Comes Back`,
    body: (
      <>
        Foxhound bills <Link to="/pricing">once a month</Link>.
      </>
    ),
  },
];

export const BILLING_ANSWER = (
  <>
    {BILLING_FAQ_PARTS.map((part) =>
      typeof part === "string" ? (
        part
      ) : (
        <Link key={part.to} to={part.to}>
          {part.label}
        </Link>
      ),
    )}
  </>
);

export const H2 = "fh-home-h2 fh-section fh-semibold fh-text";

export function HomeBlogStrip({
  blogPosts,
}: {
  blogPosts: { slug: string; title: string; excerpt: string; tags: string[] }[];
}) {
  return blogPosts.length > 0 ? (
    <section className="fh-home-band-6">
      <div className="fh-mk-wrap">
        <div className="fh-home-row-3">
          <h2 className={H2}>From the Blog</h2>
          <Link to="/blog">All articles</Link>
        </div>
        <ul className="fh-home-posts">
          {blogPosts.map((post) => (
            <li key={post.slug}>
              <Link to={`/blog/${post.slug}`}>
                <span className="fh-small fh-medium fh-soft">
                  {post.tags[0] ? titleCase(post.tags[0]) : null}
                </span>
                <h3 className="fh-home-post-title fh-semibold fh-text">{post.title}</h3>
                <p className="fh-home-text-6 fh-copy fh-soft">{post.excerpt}</p>
                <span className="fh-home-post-arrow fh-text" aria-hidden="true">
                  →
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  ) : null;
}

/** The app's panel as the Stripe Dashboard frames it, drawn with sample data: the brand bar, the panel's own lines, a caption. */
export function StripePanel({
  title = "Foxhound",
  caption,
  below,
  children,
}: {
  title?: string;
  /** Empty draws none. */
  caption: string;
  /** Drawn under the panel's box, above its caption. */
  below?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <figure className="fh-home-panel">
      <div className="fh-home-panel-box">
        <div className="fh-home-panel-bar fh-small fh-semibold">
          <HoundMark className="fh-home-panel-mark" />
          {title}
        </div>
        <div className="fh-home-panel-body">{children}</div>
      </div>
      {below}
      {caption ? <figcaption className="fh-caption fh-quiet">{caption}</figcaption> : null}
    </figure>
  );
}

// The invoice panel's steps, worded as app/lib/stripe-app/objects.server.ts (panelStep) words them: the soft decline's first three steps.
const PANEL_STEPS = [
  { at: "Dec 12, 2026", label: "Card retry", outcome: "Declined" },
  { at: "Dec 12, 2026", label: "Email", outcome: "Sent" },
  { at: "Dec 14, 2026", label: "Card retry", outcome: "Scheduled" },
];

/** One failed payment as the app's panels write it: what failed and where it stands, its kind, then its progress. */
function PanelLine({ status, where }: { status: string; where: string }) {
  return (
    <div>
      <p className="fh-small fh-medium fh-text">$149.00 failed on {status}</p>
      <p className="fh-small fh-soft">Subscription or invoice</p>
      <p className="fh-small fh-soft">{where}</p>
    </div>
  );
}

export function InvoicePanel({ caption = "On an invoice" }) {
  return (
    <StripePanel title="Foxhound Recovery" caption={caption}>
      <PanelLine status="Dec 12, 2026: Active" where="2 steps of 8 sent; next on Dec 14, 2026" />
      <div>
        <p className="fh-mb-2 fh-body fh-semibold fh-text">Steps</p>
        <ul role="list" className="fh-home-panel-steps fh-small">
          {PANEL_STEPS.map((step, i) => (
            <li key={i}>
              <span className="fh-soft">{step.at}</span>
              <span className="fh-text">{step.label}</span>
              <span className="fh-soft">{step.outcome}</span>
            </li>
          ))}
        </ul>
      </div>
    </StripePanel>
  );
}

export function DisputePanel({ caption = "On a disputed payment" }) {
  return (
    <StripePanel title="Foxhound Disputes" caption={caption}>
      <div>
        <p className="fh-small fh-medium fh-text">
          $129.00 disputed (product not received): Pending review
        </p>
        <p className="fh-small fh-soft">Evidence due Dec 20, 2026</p>
      </div>
      <span className="fh-home-panel-button fh-small fh-medium">Review response</span>
    </StripePanel>
  );
}

/** Worded as stripe-app/src words the real panels. */
export function HomeInsideStripe() {
  return (
    <section className="fh-mk-band-short">
      <div className="fh-mk-wrap">
        <h2 id="home-inside-stripe" className={`fh-mb-7 ${H2}`}>
          Inside Your Stripe Dashboard
        </h2>
        {/* A phone swipes this row, so it takes focus and the arrow keys scroll it. */}
        <div
          className="fh-home-panels"
          role="region"
          aria-labelledby="home-inside-stripe"
          tabIndex={0}
        >
          <StripePanel title="Foxhound Failed Payments" caption="On the customer page">
            <PanelLine
              status="Dec 12, 2026: Active"
              where="2 steps of 8 sent; next on Dec 14, 2026"
            />
            <PanelLine status="Sep 12, 2026: Recovered" where="Recovered $149.00 on Sep 14, 2026" />
          </StripePanel>
          <InvoicePanel />
          <DisputePanel />
        </div>
      </div>
    </section>
  );
}

const DISPUTE_STEPS: { title: string; body: React.ReactNode }[] = [
  {
    title: "Foxhound Drafts the Response",
    body: (
      <>
        Foxhound <Link to="/product/disputes">builds the evidence</Link> from the payment history
        and the signals Stripe records.
      </>
    ),
  },
  {
    title: "You Read It and Submit It",
    body: "You can do that inside Stripe or in Foxhound. Nothing goes to the bank without you unless you turn on auto-submit.",
  },
  {
    title: `You Pay ${DISPUTE_FEE} of a Dispute You Win`,
    body: `The fee is capped at ${DISPUTE_FEE_CAP} per dispute. Foxhound charges nothing for a dispute you lose. Stripe still charges its own dispute fees.`,
  },
];

// Beside the sample response. The Chrome extension is linked here and nowhere else on the page.
const SAMPLE_NOTES: { title: string; body: React.ReactNode }[] = [
  {
    title: "A Sample Response",
    body: "It is short, and it says only what your records show. You read it before it goes.",
  },
  {
    title: "Proof From Your Own Pages",
    body: (
      <>
        The <Link to="/tools/dispute-evidence-extension">Foxhound Chrome extension</Link> captures
        the pages that support a dispute and puts them in one PDF.
      </>
    ),
  },
];

export function HomeDisputes() {
  return (
    <section className="fh-mk-band-short">
      <div className="fh-mk-wrap">
        <div className="fh-home-how fh-home-how-flip">
          <DisputeLine />
          <div>
            <h2 className={`fh-mb-7 ${H2}`}>Chargebacks</h2>
            <ol className="fh-home-how-steps">
              {DISPUTE_STEPS.map((s) => (
                <li key={s.title}>
                  <div className="fh-mb-2 fh-body fh-medium fh-text">{s.title}</div>
                  <p className="fh-home-text-3 fh-copy fh-soft">{s.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </div>
        {/* The same columns as the row above: the picture under the line, the words under the steps. */}
        <div className="fh-home-how fh-home-how-flip fh-home-sample">
          <StripePanel title="Foxhound Disputes" caption="A sample response">
            <div>
              <p className="fh-small fh-medium fh-text">$129.00 disputed (product not received)</p>
              <p className="fh-small fh-soft">Product: Pro plan. Service date: Aug 14, 2026</p>
            </div>
            <p className="fh-copy fh-relaxed fh-text">
              The disputed charge of $129.00 for the Pro plan was made on November 14, 2026. The
              customer made 3 earlier successful payments, totaling $387.00. The subscription is
              active and started on August 14, 2026. The card security code check passed, and 3D
              Secure authentication succeeded.
            </p>
          </StripePanel>
          <ul role="list" className="fh-home-how-steps">
            {SAMPLE_NOTES.map((s) => (
              <li key={s.title}>
                <h3 className="fh-mb-2 fh-body fh-medium fh-text">{s.title}</h3>
                <p className="fh-home-text-3 fh-copy fh-soft">{s.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

// Only tools a merchant can use today. The Chrome extension is linked under Chargebacks, where it is used.
const WORK_PLACES = [
  {
    name: "Slack",
    to: "/docs/slack",
    text: "A failed payment posts to your channel, and its line fills in as retries and emails run.",
  },
  {
    name: "Claude and Other AI Apps",
    to: "/docs/platform#connecting-an-agent",
    text: "Ask about failed payments and disputes from any app that supports MCP.",
  },
  {
    name: "Grok Bot",
    to: "/tools/grok-bot",
    text: "Paste a dispute or a declined payment, and the bot says what to do.",
  },
];

/** Foxhound's message in a Slack channel, drawn with sample data as the Stripe panels are: who posted, what happened, the payment's line, where it stands (lib/integrations/slack-message.ts words the real one). */
function SlackMessage() {
  return (
    <figure className="fh-home-panel fh-home-message">
      <div className="fh-home-panel-box">
        <div className="fh-home-message-bar fh-small fh-medium fh-soft"># payments</div>
        <div className="fh-home-panel-body">
          <div className="fh-home-message-head">
            <span className="fh-home-message-icon">
              <HoundMark />
            </span>
            <div>
              <p className="fh-small">
                <span className="fh-semibold fh-text">Foxhound</span>{" "}
                <span className="fh-home-message-app fh-tiny fh-medium fh-soft">APP</span>{" "}
                <span className="fh-caption fh-quiet">9:41 AM</span>
              </p>
              <p className="fh-body fh-medium fh-text">$79.00 recovered</p>
              <p className="fh-small fh-soft">Sam Rivera, Team plan</p>
            </div>
            <span className="fh-home-panel-button fh-small fh-medium">Open in Foxhound</span>
          </div>
          <div className="fh-home-message-line">
            <p className="fh-small fh-soft">Soft decline: insufficient funds</p>
            <MessageLine />
            <p className="fh-small fh-soft">{MESSAGE_LINE_PAID}</p>
          </div>
        </div>
      </div>
      <figcaption className="fh-caption fh-quiet">In your Slack channel</figcaption>
    </figure>
  );
}

export function HomeIntegrations() {
  return (
    <section className="fh-mk-band-short">
      <div className="fh-mk-wrap">
        <div className="fh-home-how">
          <div>
            <h2 className={`fh-mb-7 ${H2}`}>Where You Already Work</h2>
            <ul role="list" className="fh-home-how-steps">
              {WORK_PLACES.map((place) => (
                <li key={place.name}>
                  <div className="fh-mb-2 fh-body fh-medium fh-text">
                    <Link to={place.to}>{place.name}</Link>
                  </div>
                  <p className="fh-home-text-3 fh-copy fh-soft">{place.text}</p>
                </li>
              ))}
            </ul>
            <p className="fh-home-note">
              <Link to={INTEGRATIONS_PATH} className="fh-hover-group fh-body fh-brand">
                All integrations <Arrow />
              </Link>
            </p>
          </div>
          <SlackMessage />
        </div>
      </div>
    </section>
  );
}

const FREE_AUDIT = "Free failed-payment audit";

/** Every public page's last section: what to do next, then the install and the free audit. */
export function Closing({
  title = "Start With the Payments That Already Failed",
  text = "Foxhound reads your last 30 days of failed payments and disputes.",
  lead = "install",
  actions,
}: {
  title?: string;
  text?: React.ReactNode;
  /** Which button is the amber one. */
  lead?: "install" | "audit";
  /** In place of the two buttons. */
  actions?: React.ReactNode;
}) {
  const install = (
    <ButtonLink
      key="install"
      href={STRIPE_APP_LISTING_URL}
      away
      variant={lead === "install" ? "primary" : "secondary"}
      size="lg"
    >
      Install from Stripe
    </ButtonLink>
  );
  const audit = (
    <ButtonLink
      key="audit"
      to="/audit"
      variant={lead === "audit" ? "primary" : "secondary"}
      size="lg"
    >
      {FREE_AUDIT}
    </ButtonLink>
  );
  return (
    <section className="fh-mk-band fh-close">
      <div className="fh-mk-wrap fh-close-row">
        <div>
          <h2 className={`fh-mb-3 ${H2}`}>{title}</h2>
          {text ? <p className="fh-copy fh-soft">{text}</p> : null}
        </div>
        <div className="fh-close-actions" data-density="comfortable">
          {actions ?? (lead === "install" ? [install, audit] : [audit, install])}
        </div>
      </div>
    </section>
  );
}

/** Rows of a name, a line, a link and a picture: /products and /demos. */
export function PictureRows({
  rows,
  stacked,
}: {
  /** Each picture under its text at every width, for a picture that needs the full column. */
  stacked?: boolean;
  rows: {
    name: string;
    text: string;
    note?: string;
    link: { to: string; label: string; rel?: string };
    picture: React.ReactNode;
  }[];
}) {
  return (
    <ul role="list" className="fh-products-rows" data-stacked={stacked ? "" : undefined}>
      {rows.map((row) => (
        <li key={row.name}>
          <div>
            <h2 className={`fh-mb-3 ${H2}`}>{row.name}</h2>
            <p className={`${row.note ? "fh-mb-3" : "fh-mb-5"} fh-copy fh-relaxed fh-soft`}>
              {row.text}
            </p>
            {row.note ? <p className="fh-mb-5 fh-body fh-medium fh-text">{row.note}</p> : null}
            <Link to={row.link.to} rel={row.link.rel} className="fh-hover-group fh-body fh-brand">
              {row.link.label} <Arrow />
            </Link>
          </div>
          <div className="fh-products-picture">{row.picture}</div>
        </li>
      ))}
    </ul>
  );
}

/** The questions on every public page: the heading beside the list, one open at a time, the first open, every answer in the HTML. */
export function Questions({
  name,
  items,
}: {
  name: string;
  items: readonly { question: string; answer: React.ReactNode }[];
}) {
  return (
    <div className="fh-questions-row">
      <h2 className={H2}>Questions</h2>
      <div className="fh-questions">
        {items.map((item, index) => (
          <details key={item.question} name={name} open={index === 0}>
            <summary className="fh-body fh-medium fh-text">{item.question}</summary>
            <div className="fh-questions-answer fh-copy fh-soft">{item.answer}</div>
          </details>
        ))}
      </div>
    </div>
  );
}
