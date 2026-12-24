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
  SEQUENCE_DAYS,
  DISPUTE_FEE,
  DISPUTE_FEE_CAP,
} from "~/lib/marketing/home-copy";
import { DECLINE_CATEGORY_COUNT_WORD_LOWER } from "~/lib/marketing/decline-categories";

export function Arrow() {
  return <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />;
}

export const HOW_IT_WORKS: { title: string; body: React.ReactNode }[] = [
  {
    title: "Install it from Stripe",
    // The install is read and write, so the copy says where the writes are listed, not "read-only". Stripe's own install
    // page lists every permission before the merchant approves.
    body: (
      <>
        Add Foxhound from the{" "}
        <a href={STRIPE_APP_LISTING_URL} rel="external">
          Stripe App Marketplace
        </a>{" "}
        and approve the permissions Stripe lists. It leaves your Stripe Billing settings alone. The{" "}
        <Link to="/security">security page</Link> lists everything it can change.
      </>
    ),
  },
  {
    title: "It works each failed payment",
    // Not "timed to card network retry windows": the engine times its steps by decline category.
    body: (
      <>
        When a payment fails, Foxhound sorts the decline into one of{" "}
        {DECLINE_CATEGORY_COUNT_WORD_LOWER} kinds and follows that kind&apos;s{" "}
        <Link to="/product/recovery">schedule of card retries and emails</Link>. The longest runs{" "}
        {SEQUENCE_DAYS} days. Each email is written for that customer.
      </>
    ),
  },
  {
    title: `You pay ${RECOVERY_FEE} of what comes back`,
    body: (
      <>
        Once a month Foxhound bills{" "}
        <Link to="/pricing">{RECOVERY_FEE} of the payments it recovered</Link> that you have held
        for {MATURITY_DAYS} days. A payment that never comes back costs nothing, and neither does
        one Stripe recovers on its own. There is no minimum and no setup fee.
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

/** The app's payment panel with one dispute on it, drawn with sample data and worded as stripe-app/src/components/RecoveryLine.tsx (DisputeLine) and DisputeReview.tsx word a real one. */
function StripePanelSample() {
  return (
    <figure className="fh-home-panel">
      <div className="fh-home-panel-box">
        <div className="fh-home-panel-bar fh-small fh-semibold">
          <HoundMark className="fh-home-panel-mark" />
          Foxhound
        </div>
        <div className="fh-home-panel-body">
          <p className="fh-body fh-semibold fh-text">Disputes</p>
          <div>
            <p className="fh-small fh-medium fh-text">
              $129.00 disputed (product not received): Pending review
            </p>
            <p className="fh-small fh-soft">Evidence due Dec 20</p>
          </div>
          <span className="fh-home-panel-button fh-small fh-medium">Review response</span>
        </div>
      </div>
      <figcaption className="fh-caption fh-quiet">
        The panel on a disputed payment. Sample data.
      </figcaption>
    </figure>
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
          <StripePanelSample />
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
