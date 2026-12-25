// Pieces of the home page (routes/home.tsx split): arrows, the how-it-works steps
// and the billing answer.

import { Icon, iconArrowRight } from "capsomer/react/icons";
import { Link } from "capsomer/react/link";
import { HoundMark } from "~/components/hound-mark";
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
function StripePanel({ caption, children }: { caption: string; children: React.ReactNode }) {
  return (
    <figure className="fh-home-panel">
      <div className="fh-home-panel-box">
        <div className="fh-home-panel-bar fh-small fh-semibold">
          <HoundMark className="fh-home-panel-mark" />
          Foxhound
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

/** Where the app shows in Stripe: the home panel drawn beside what the panels on an invoice, a customer and a payment show. */
export function HomeInsideStripe() {
  return (
    <section className="fh-mk-band-short">
      <div className="fh-mk-wrap">
        <div className="fh-home-inside-row fh-home-inside-flip">
          <div>
            <h2 className={`fh-mb-6 ${H2}`}>Inside your Stripe Dashboard</h2>
            <div className="fh-home-how-steps">
              <p className="fh-copy fh-soft">
                Foxhound adds a panel to the Stripe pages you already use. On your home page it
                shows what it recovered this month, your recovery rate, what is still at risk, and
                your open disputes.
              </p>
              <p className="fh-copy fh-soft">
                Open an invoice, a customer, or a payment, and the panel shows what Foxhound is
                doing about it. You see the retries and emails it has scheduled, and any dispute
                with its drafted response.
              </p>
            </div>
          </div>
          <StripePanel caption="The panel on your Stripe home page. Sample data.">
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
        </div>
      </div>
    </section>
  );
}

/** Chargebacks: what Foxhound drafts, who submits it and what a win costs. The fee and its cap are the billing constants. */
export function HomeDisputes() {
  return (
    <section className="fh-mk-band-short">
      <div className="fh-mk-wrap">
        <div className="fh-mb-7-5 fh-center">
          <h2 className={H2}>Chargebacks</h2>
        </div>
        <div className="fh-home-inside-row">
          <StripePanel caption="The panel on a disputed payment. Sample data.">
            <p className="fh-body fh-semibold fh-text">Disputes</p>
            <div>
              <p className="fh-small fh-medium fh-text">
                $129.00 disputed (product not received): Pending review
              </p>
              <p className="fh-small fh-soft">Evidence due Dec 20</p>
            </div>
            <span className="fh-home-panel-button fh-small fh-medium">Review response</span>
          </StripePanel>
          <div className="fh-home-how-steps">
            <p className="fh-copy fh-soft">
              When a customer disputes a charge, Foxhound{" "}
              <Link to="/product/disputes">drafts the response</Link> from the payment&apos;s
              history, Stripe&apos;s own signals, and the transaction record.
            </p>
            <p className="fh-copy fh-soft">
              You read it and submit it, inside Stripe or in Foxhound. Nothing goes to Stripe
              without you unless you turn on auto-submit.
            </p>
            <p className="fh-copy fh-soft">
              The fee is {DISPUTE_FEE} of a dispute you win, capped at {DISPUTE_FEE_CAP}. A dispute
              you lose costs nothing.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
