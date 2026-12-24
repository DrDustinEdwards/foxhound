import { pageMeta } from "~/lib/seo/meta";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import "capsomer/status.css";
import "capsomer/button.css";
import "capsomer/disclosure.css";
import "capsomer/source-line.css";
// Capsomer's tokens and the amber family (capbase layer), which every part on this page reads. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";
import { AwayLink, Link, ButtonLink } from "capsomer/react/link";
import { Hero } from "capsomer/react/hero";
import "capsomer/hero.css";
import { EmailSamples } from "~/components/email-samples";
import { ConnectStripeAction } from "~/components/marketing-card";
import { ScheduleChart } from "~/components/schedule-chart";
import { Table } from "capsomer/react/table";
import "capsomer/table.css";
import { RecoveryCalculator } from "~/components/recovery-calculator";
import { getDb } from "~/db";
import { STRIPE_APP_LISTING_URL } from "~/lib/constants";
import { getFeaturedPost, listLivePosts } from "~/lib/blog/queries.server";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { blogStripCards } from "~/lib/marketing/blog-strip";
import {
  BILLING_FAQ_QUESTION,
  FAQS,
  HERO_LEAD,
  HOME_META_DESCRIPTION,
  HOME_TITLE,
  MATURITY_DAYS,
  PRODUCT_CARDS,
  RECOVERY_FEE,
} from "~/lib/marketing/home-copy";
import { PRODUCT_ORDER, PRODUCTS } from "~/lib/marketing/products";
import {
  organizationJsonLd,
  siteUrl,
  softwareApplicationJsonLd,
  speakableWebPageJsonLd,
  websiteJsonLd,
} from "~/lib/seo/jsonld";
import type { Route } from "./+types/home";
import {
  Arrow,
  HOW_IT_WORKS,
  BILLING_ANSWER,
  H2,
  HomeBlogStrip,
  HomeComparison,
  HomeStats,
} from "~/components/home-parts";
import "~/home.css";

// The marketing home page, in order: the hero, the stats, the comparison, the calculator, the FAQ and the closing block. Copy, and every number in it read from the engine, is in lib/marketing/home-copy.ts.

export function meta({ loaderData }: Route.MetaArgs) {
  // JSON-LD: Organization, SoftwareApplication, the Speakable WebPage and the WebSite. Every URL comes from the loader's siteUrl.
  return pageMeta(
    loaderData,
    {
      title: HOME_TITLE,
      fullTitle: true,
      description: HOME_META_DESCRIPTION,
      path: "/",
    },
    (url) => [
      organizationJsonLd(url),
      softwareApplicationJsonLd(url),
      speakableWebPageJsonLd(url, {
        path: "/",
        selectors: [".speakable-hero", ".speakable-how-it-works", ".speakable-faq"],
      }),
      websiteJsonLd(url),
    ],
  );
}

// The blog strip: the featured post first, then the two most recent that are not it, or the three most recent when nothing is featured. Trimmed-column queries, never the full-body select.
export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  // The blog strip is the page's only database read. A D1 error drops the
  // strip (it renders nothing when empty), never the whole home page.
  let blogPosts: Awaited<ReturnType<typeof listLivePosts>> = [];
  try {
    const db = getDb(env);
    const [featured, latest] = await Promise.all([getFeaturedPost(db), listLivePosts(db, 5)]);
    blogPosts = blogStripCards(featured, latest);
  } catch (err) {
    console.error("home blog strip read failed", err);
  }
  return { siteUrl: siteUrl(env), blogPosts };
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const { blogPosts } = loaderData;

  return (
    // Capsomer's amber family with Foxhound's neutrals.
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <div className="fh-home-band speakable-hero">
        <div className="fh-mk-wrap">
          <Hero
            className="fh-home-hero"
            title={<>You pay when you recover. Not before.</>}
            lead={
              <>
                {HERO_LEAD} <span className="fh-mono fh-text">{RECOVERY_FEE}</span> of what Foxhound
                recovers. Anything Stripe would have recovered on its own is free. Nothing until you
                have held the money for <span className="fh-mono fh-text">{MATURITY_DAYS}</span>{" "}
                days.
              </>
            }
            actions={
              <div className="fh-density" data-density="comfortable">
                <ButtonLink
                  href={STRIPE_APP_LISTING_URL}
                  away
                  className="fh-semibold"
                  variant="primary"
                  size="lg"
                >
                  Install from Stripe
                </ButtonLink>
                <ButtonLink to="/audit" variant="secondary" size="lg">
                  Run your free audit
                </ButtonLink>
                <p className="fh-home-market fh-caption">
                  <AwayLink href={STRIPE_APP_LISTING_URL}>On the Stripe App Marketplace</AwayLink>
                </p>
              </div>
            }
            aside={
              <div className="fh-mk-ruled">
                <h2 className="fh-mb-4 fh-body fh-semibold fh-text">
                  What Foxhound does after each kind of decline
                </h2>
                <ScheduleChart />
              </div>
            }
          />
        </div>
      </div>

      <HomeStats />

      <HomeComparison />

      <section className="fh-mk-band speakable-how-it-works">
        <div className="fh-mk-wrap fh-mk-ruled fh-mk-split">
          <h2 className={H2}>How it works</h2>
          <ol role="list" className="fh-mk-rows fh-home-steps">
            {HOW_IT_WORKS.map((s) => (
              <li key={s.title} className="fh-home-step">
                <span className="fh-body fh-medium fh-text">{s.title}</span>
                <p className="fh-home-text-3 fh-copy fh-soft">{s.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="fh-mk-band">
        <div className="fh-mk-wrap fh-mk-ruled fh-mk-split">
          <h2 className={H2}>What failed payments cost you</h2>
          <RecoveryCalculator />
        </div>
      </section>

      <section id="products" className="fh-mk-band">
        <div className="fh-mk-wrap fh-mk-ruled fh-mk-split">
          <h2 className={H2}>Products</h2>
          <Table
            caption="Foxhound's products and prices"
            captionHidden
            reflow
            className="fh-mk-blocks"
          >
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col">Price</th>
                <th scope="col">What it does</th>
              </tr>
            </thead>
            <tbody>
              {PRODUCT_ORDER.map((key) => (
                <tr key={key}>
                  <td data-label="Product">
                    <Link to={PRODUCTS[key].href} className="fh-item-title fh-semibold">
                      {PRODUCTS[key].name}
                    </Link>
                  </td>
                  <td data-label="Price">
                    <span className="fh-small fh-text">{PRODUCT_CARDS[key].price}</span>
                  </td>
                  <td data-label="What it does">
                    <span className="fh-small fh-soft">{PRODUCT_CARDS[key].description}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      </section>

      <section className="fh-mk-band">
        <div className="fh-mk-wrap fh-mk-ruled fh-mk-split">
          {/* The sample runs its own prompt on its own model (MODEL_MARKETING_EMAIL_SAMPLE) for a fictional customer, so the copy never calls it the product's own email. */}
          <h2 className={H2}>What a Foxhound recovery email looks like</h2>
          <EmailSamples />
        </div>
      </section>

      <section className="fh-mk-band speakable-faq">
        <div className="fh-mk-wrap fh-mk-ruled fh-mk-split">
          <h2 className={H2}>Common questions</h2>
          <div>
            {FAQS.map((faq) => (
              <details
                key={faq.question}
                className="cap-disclosure"
                data-variant="accordion"
                name="home-faq"
              >
                <summary>{faq.question}</summary>
                <div className="cap-disclosure-body">
                  <p className="fh-mk-measure fh-copy fh-soft">
                    {faq.question === BILLING_FAQ_QUESTION ? BILLING_ANSWER : faq.answer}
                  </p>
                </div>
              </details>
            ))}
          </div>
        </div>
      </section>

      <HomeBlogStrip blogPosts={blogPosts} />

      <section className="fh-mk-band">
        <div className="fh-mk-wrap fh-mk-ruled fh-mk-split">
          <h2 className={H2}>Recover your failed payments</h2>
          <div>
            <p className="fh-mk-measure fh-body fh-relaxed fh-soft">
              Install the Foxhound app from Stripe and it starts on your next failed payment or
              dispute. No setup fee, no card.
            </p>
            <div className="fh-home-close">
              <ConnectStripeAction />
              <Link to="/demos/recovery" rel="nofollow" className="fh-hover-group fh-copy">
                View Recovery demo <Arrow />
              </Link>
              <Link to="/demos/disputes" rel="nofollow" className="fh-hover-group fh-copy">
                View Disputes demo <Arrow />
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

export const headers = () => publicPageHeaders();
