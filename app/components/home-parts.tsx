// Pieces of the home page (routes/home.tsx split): arrows, the how-it-works steps
// and the billing answer.

import { Icon, iconArrowRight } from "capsomer/react/icons";
import { Link } from "capsomer/react/link";
import { SourceLine } from "capsomer/react/source-line";
import { Table } from "capsomer/react/table";
import "capsomer/table.css";
import { STRIPE_APP_LISTING_URL } from "~/lib/constants";
import {
  BILLING_FAQ_PARTS,
  citation,
  COMPARISON_ROWS,
  STATS,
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

export function HomeStats() {
  return (
    <section className="fh-home-band-2">
      <div className="fh-mk-wrap">
        <div>
          <div className="fh-mb-8 fh-center">
            <h2 className={H2}>Failed payments in Stripe&apos;s numbers</h2>
          </div>
        </div>
        <div className="fh-home-grid-2">
          {STATS.map((item) => (
            <div key={item.stat} className="fh-home-grid-3">
              <div className="fh-home-col">
                <div className="fh-mb-5 fh-mono fh-hero fh-semibold fh-tight fh-brand">
                  {item.stat}
                </div>
                <p className="fh-home-text-2 fh-copy fh-soft">{item.body}</p>
                <SourceLine href={item.href} name={citation(item.href)} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function HomeComparison() {
  return (
    <section className="fh-mk-band">
      <div className="fh-mk-wrap">
        <div className="fh-mb-8 fh-center">
          <h2 className={H2}>Stripe plus Foxhound</h2>
        </div>
        <Table caption="What Stripe does and what Foxhound adds" captionHidden reflow>
          <thead>
            <tr>
              <th scope="col">Stripe</th>
              <th scope="col">Foxhound adds</th>
            </tr>
          </thead>
          <tbody>
            {COMPARISON_ROWS.map((row) => (
              <tr key={row.stripeTitle}>
                <td data-label="Stripe">
                  <p className="fh-mb-3 fh-body fh-medium fh-text">{row.stripeTitle}</p>
                  <p className="fh-home-text-3 fh-copy fh-soft">{row.stripeBody}</p>
                </td>
                <td data-label="Foxhound adds">
                  <p className="fh-mb-3 fh-body fh-semibold fh-text">
                    <Link to={row.foxhoundHref}>{row.foxhoundTitle}</Link>
                  </p>
                  <p className="fh-home-text-3 fh-copy fh-soft">{row.foxhoundBody}</p>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </section>
  );
}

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
