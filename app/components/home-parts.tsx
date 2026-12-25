// Pieces of the home page (routes/home.tsx split): arrows, the how-it-works steps
// and the billing answer.

import { Icon, iconArrowRight } from "capsomer/react/icons";
import { Link } from "capsomer/react/link";
import { HoundMark } from "~/components/hound-mark";
import { DisputeLine } from "~/components/route-lines";
import { STRIPE_APP_LISTING_URL } from "~/lib/constants";
import {
  BILLING_FAQ_PARTS,
  MATURITY_DAYS,
  RECOVERY_FEE,
  DISPUTE_FEE,
  DISPUTE_FEE_CAP,
} from "~/lib/marketing/home-copy";

export function Arrow() {
  return <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />;
}

export const HOW_IT_WORKS: { title: string; body: React.ReactNode }[] = [
  {
    title: "Install it from Stripe",
    // The install is read and write, so the copy says where the writes are listed, not "read-only".
    body: (
      <>
        Add Foxhound from the{" "}
        <a href={STRIPE_APP_LISTING_URL} rel="external">
          Stripe App Marketplace
        </a>
        . It leaves your Stripe Billing settings alone, and the{" "}
        <Link to="/security">security page</Link> lists what it can change.
      </>
    ),
  },
  {
    title: "Foxhound goes after each failed payment",
    // Not "timed to card network retry windows": the engine times its steps by decline category.
    body: (
      <>
        It retries the card and emails the customer on a{" "}
        <Link to="/product/recovery">schedule</Link> set by why the payment failed.
      </>
    ),
  },
  {
    title: `You pay ${RECOVERY_FEE} of what comes back`,
    body: (
      <>
        Foxhound bills once a month, after you have held the money for {MATURITY_DAYS} days. A
        payment that never comes back <Link to="/pricing">costs nothing</Link>.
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
  blogPosts: { slug: string; title: string; tags: string[] }[];
}) {
  return blogPosts.length > 0 ? (
    <section className="fh-home-band-6">
      <div className="fh-mk-wrap">
        <div>
          <div className="fh-home-row-3">
            <h2 className="fh-copy fh-regular fh-soft">From the blog</h2>
            <Link to="/blog" className="fh-mk-quiet-link fh-hover-group fh-caption fh-quiet">
              All articles <Arrow />
            </Link>
          </div>
        </div>
        <div className="fh-home-grid-6">
          {blogPosts.map((post) => (
            <div key={post.slug} className="fh-home-grid-3">
              <Link to={`/blog/${post.slug}`} className="fh-home-link-3 cap-panel">
                <div className="cap-panel-body">
                  <div className="cap-stack fh-home-block-14" data-gap="4">
                    {post.tags[0] ? (
                      <div className="fh-mono fh-tiny fh-quiet">
                        {post.tags[0].replace(/-/g, " ")}
                      </div>
                    ) : null}
                    <h3 className="fh-home-title-3 fh-item-title fh-medium fh-text">
                      {post.title}
                    </h3>
                  </div>
                </div>
              </Link>
            </div>
          ))}
        </div>
      </div>
    </section>
  ) : null;
}

/** The app's panel as the Stripe Dashboard frames it, drawn with sample data: the brand bar, the panel's own lines, a caption. */
function StripePanel({
  title = "Foxhound",
  caption,
  children,
}: {
  title?: string;
  caption: string;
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
      <figcaption className="fh-caption fh-quiet">{caption}</figcaption>
    </figure>
  );
}

// The home panel's four figures, labeled as stripe-app/src/components/Summary.tsx labels them. The sample values are the
// hero queue's own end state: two payments recovered, one still in recovery.
const PANEL_FIGURES: { label: string; value: string; note?: string }[] = [
  { label: "Recovered this month", value: "$478.00" },
  { label: "Recovery rate", value: "67%" },
  { label: "At risk now", value: "$599.00", note: "1 payment in recovery" },
  { label: "Open disputes", value: "1" },
];

// The invoice panel's steps, worded as app/lib/stripe-app/objects.server.ts (panelStep) words them: the soft decline's first three steps.
const PANEL_STEPS = [
  { at: "Dec 12, 2026", label: "Card retry", outcome: "Declined" },
  { at: "Dec 12, 2026", label: "Email", outcome: "Sent" },
  { at: "Dec 14, 2026", label: "Card retry", outcome: "Scheduled" },
];

/** Where the app shows in Stripe: three of its panels drawn side by side, worded as stripe-app/src words the real ones. */
export function HomeInsideStripe() {
  return (
    <section className="fh-mk-band-short">
      <div className="fh-mk-wrap">
        <h2 className={`fh-mb-3 ${H2}`}>Inside your Stripe Dashboard</h2>
        <p className="fh-mb-7 fh-copy fh-soft">
          Foxhound adds a panel to the Stripe pages you already use. These three show sample data.
        </p>
        <div className="fh-home-panels">
          <StripePanel caption="On your Stripe home page">
            <dl className="fh-home-panel-figures">
              {PANEL_FIGURES.map((f) => (
                <div key={f.label}>
                  <dt className="fh-small fh-soft">{f.label}</dt>
                  <dd className="fh-body fh-semibold fh-text">{f.value}</dd>
                  {f.note ? <dd className="fh-small fh-soft">{f.note}</dd> : null}
                </div>
              ))}
            </dl>
          </StripePanel>
          <StripePanel title="Foxhound recovery" caption="On an invoice with a failed payment">
            <div>
              <p className="fh-small fh-medium fh-text">$149.00 failed on Dec 12, 2026: Active</p>
              <p className="fh-small fh-soft">Subscription or invoice</p>
              <p className="fh-small fh-soft">2 steps of 8 sent; next on Dec 14, 2026</p>
            </div>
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
          <StripePanel caption="On a disputed payment">
            <p className="fh-body fh-semibold fh-text">Disputes</p>
            <div>
              <p className="fh-small fh-medium fh-text">
                $129.00 disputed (product not received): Pending review
              </p>
              <p className="fh-small fh-soft">Evidence due Dec 20, 2026</p>
            </div>
            <span className="fh-home-panel-button fh-small fh-medium">Review response</span>
          </StripePanel>
        </div>
      </div>
    </section>
  );
}

const DISPUTE_STEPS: { title: string; body: React.ReactNode }[] = [
  {
    title: "Foxhound drafts the response",
    body: (
      <>
        When a customer disputes a charge, Foxhound{" "}
        <Link to="/product/disputes">builds the evidence</Link> from the payment&apos;s history and
        Stripe&apos;s own signals.
      </>
    ),
  },
  {
    title: "You read it and submit it",
    body: "You can do that inside Stripe or in Foxhound. Nothing goes to the bank without you unless you turn on auto-submit.",
  },
  {
    title: `You pay ${DISPUTE_FEE} of a dispute you win`,
    body: `The fee is capped at ${DISPUTE_FEE_CAP}. A dispute you lose costs nothing.`,
  },
];

/** Chargebacks, the mirror of How it works: one sample dispute down its line, beside the three steps it shows. */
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
      </div>
    </section>
  );
}
