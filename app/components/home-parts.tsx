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
} from "~/lib/marketing/home-copy";

export function Arrow() {
  return <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />;
}

export const HOW_IT_WORKS: { title: string; body: React.ReactNode }[] = [
  {
    title: "Connect Stripe",
    // The install is read and write, so the copy says what the writes are for, not "read-only". Stripe's own install
    // page lists every permission before the merchant approves.
    body: (
      <>
        Install the Foxhound{" "}
        <a href={STRIPE_APP_LISTING_URL} rel="external">
          Stripe App
        </a>{" "}
        and approve the permissions Stripe lists. Foxhound leaves your Stripe Billing settings as
        they are.
      </>
    ),
  },
  {
    title: "Foxhound runs sequences",
    // Not "timed to card network retry windows": the engine times its steps by decline category.
    body: (
      <>
        When a payment fails, Foxhound classifies the decline and starts a{" "}
        <Link to="/product/recovery">{SEQUENCE_DAYS}-day custom email sequence</Link>, with a silent
        retry ahead of the first email wherever the decline can be retried.
      </>
    ),
  },
  {
    title: `Pay ${RECOVERY_FEE} of matured recoveries`,
    body: (
      <>
        Monthly invoice for{" "}
        <Link to="/pricing">{RECOVERY_FEE} of the prior month&apos;s recoveries</Link> that have
        matured for {MATURITY_DAYS}+ days. Nothing owed on failed recoveries or Stripe&apos;s own
        baseline recoveries. No minimums, no setup fees.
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

/** The sample recovery the drawn panel shows, worded as stripe-app/src/components/RecoveryLine.tsx words a real one. */
const PANEL_STEPS = [
  { at: "Dec 12", label: "Card retry", outcome: "Declined" },
  { at: "Dec 12", label: "Email", outcome: "Sent" },
  { at: "Dec 14", label: "Card retry", outcome: "Scheduled" },
  { at: "Dec 15", label: "Email", outcome: "Scheduled" },
  { at: "Dec 19", label: "Email", outcome: "Scheduled" },
];

/** The app's invoice panel, drawn here with sample data in the layout the Stripe Dashboard gives it. */
export function StripePanelSample() {
  return (
    <figure className="fh-home-panel">
      <div className="fh-home-panel-box">
        <div className="fh-home-panel-bar fh-small fh-semibold">
          <HoundMark className="fh-home-panel-mark" />
          Foxhound
        </div>
        <div className="fh-home-panel-body">
          <p className="fh-body fh-semibold fh-text">Foxhound recovery</p>
          <div>
            <p className="fh-small fh-medium fh-text">$149.00 failed on Dec 12: Active</p>
            <p className="fh-small fh-soft">Subscription or invoice</p>
            <p className="fh-small fh-soft">2 steps of 8 sent; next on Dec 14</p>
          </div>
          <div>
            <p className="fh-mb-2 fh-small fh-semibold fh-text">Steps</p>
            <ul className="fh-home-panel-steps fh-small">
              {PANEL_STEPS.map((s) => (
                <li key={s.at + s.label}>
                  <span className="fh-soft">{s.at}</span>
                  <span className="fh-text">{s.label}</span>
                  <span className="fh-soft">{s.outcome}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
      <figcaption className="fh-caption fh-quiet">The panel on an invoice. Sample data.</figcaption>
    </figure>
  );
}
