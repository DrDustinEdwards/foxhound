import { pageMeta } from "~/lib/seo/meta";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import "capsomer/button.css";
import "capsomer/disclosure.css";

import "~/site-header.css";
import { AwayLink, Link, ButtonLink } from "capsomer/react/link";
import { Hero } from "capsomer/react/hero";
import "capsomer/hero.css";
import { DECLINE_PICK_ID, EmailSamples } from "~/components/email-samples";
import { PaymentBoard } from "~/components/payment-board";
import { ScheduleChart } from "~/components/schedule-chart";
import { IndexRows, PricePlate } from "~/components/index-rows";
import { RecoveryCalculator } from "~/components/recovery-calculator";
import { getDb } from "~/db";
import { STRIPE_APP_LISTING_URL } from "~/lib/constants";
import { getFeaturedPost, listLivePosts } from "~/lib/blog/queries.server";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { BLOG_STRIP_SIZE, blogStripCards } from "~/lib/marketing/blog-strip";
import { EXPIRED_RETRY_DAY, SAMPLE_PAYMENT } from "~/lib/marketing/receipt-samples";
import {
  BILLING_FAQ_QUESTION,
  FAQS,
  HERO_LEAD,
  HOME_META_DESCRIPTION,
  HOME_TITLE,
} from "~/lib/marketing/home-copy";
import { PRODUCT_ORDER, PRODUCTS } from "~/lib/marketing/products";
import {
  CARD_DATA_LINE,
  DISCONNECT_LINE,
  EVIDENCE_APPROVAL_LINE,
  OPERATOR_LINE,
  STRIPE_WRITES_LIMITS,
} from "~/lib/marketing/trust-copy";
import {
  organizationJsonLd,
  siteUrl,
  softwareApplicationJsonLd,
  speakableWebPageJsonLd,
  websiteJsonLd,
} from "~/lib/seo/jsonld";
import type { Route } from "./+types/home";
import { Arrow, BILLING_ANSWER, H2 } from "~/components/home-parts";
import "~/home.css";

// The marketing home page, in order: the hero and its board of six sample payments, each decline type's schedule, the
// email a customer gets, the price, what Foxhound can do in a Stripe account, the questions and the closing sign. One
// sample payment, the board's first row, runs through them: its ringed stop on the chart, its email and its fee. Copy,
// and every number in it read from the engine, is in lib/marketing/home-copy.ts.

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
        selectors: [".speakable-hero", ".speakable-schedule", ".speakable-faq"],
      }),
      websiteJsonLd(url),
    ],
  );
}

// The blog list: the featured post first, then the most recent that are not it, five in all, so it ends level with the questions beside it. Trimmed-column queries, never the full-body select.
export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  // The blog strip is the page's only database read. A D1 error drops the
  // strip (it renders nothing when empty), never the whole home page.
  let blogPosts: Awaited<ReturnType<typeof listLivePosts>> = [];
  try {
    const db = getDb(env);
    const [featured, latest] = await Promise.all([
      getFeaturedPost(db),
      listLivePosts(db, BLOG_STRIP_SIZE),
    ]);
    blogPosts = blogStripCards(featured, latest);
  } catch (err) {
    console.error("home blog strip read failed", err);
  }
  return { siteUrl: siteUrl(env), blogPosts };
}

// What a merchant asks before granting access, in /security's own sentences (lib/marketing/trust-copy.ts).
const STRIPE_ACCESS: [string, React.ReactNode][] = [
  [
    "What it never does",
    <>
      Foxhound {STRIPE_WRITES_LIMITS}. <Link to="/security">Every write it makes</Link> is on the
      security page.
    </>,
  ],
  ["Card numbers", CARD_DATA_LINE],
  [
    "Dispute evidence",
    <>
      {EVIDENCE_APPROVAL_LINE} <Link to="/product/disputes">See a drafted example</Link>.
    </>,
  ],
  ["Leaving", DISCONNECT_LINE],
  ["Who runs it", OPERATOR_LINE],
];

export default function Home({ loaderData }: Route.ComponentProps) {
  const { blogPosts } = loaderData;

  return (
    // Capsomer's amber family with Foxhound's neutrals.
    <div className="fh-cap fh-home" data-cap-site="foxhound" data-family="amber">
      <div className="fh-home-band speakable-hero">
        <div className="fh-mk-wrap">
          <Hero
            className="fh-home-hero"
            title={<>Recover failed Stripe payments. Pay nothing until you do.</>}
            lead={HERO_LEAD}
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
                <Link to="/demos" className="fh-home-demo fh-semibold">
                  Try the demo
                </Link>
                <p className="fh-home-market fh-caption">
                  <AwayLink href={STRIPE_APP_LISTING_URL}>On the Stripe App Marketplace</AwayLink>.
                  No sign-up for the demo.
                </p>
              </div>
            }
            aside={<PaymentBoard />}
          />
        </div>
      </div>

      <section className="fh-mk-band speakable-schedule">
        <div className="fh-mk-wrap fh-home-sec">
          <div className="fh-home-head">
            <h2 className={H2}>What Foxhound does after each kind of decline</h2>
            <p className="fh-copy fh-soft">
              Foxhound sorts every failed payment into one of six decline types. Each type has its
              own schedule of card retries and customer emails.
            </p>
          </div>
          <div className="fh-home-body">
            <div className="fh-board fh-board-pad">
              <ScheduleChart
                pick={DECLINE_PICK_ID}
                ring={{ category: SAMPLE_PAYMENT.category, hours: SAMPLE_PAYMENT.wonAtHours }}
              />
            </div>
            <p className="fh-home-thread fh-small fh-soft">
              The <b>{SAMPLE_PAYMENT.amount}</b> soft decline at the top of the page was paid by its
              day {SAMPLE_PAYMENT.wonOnDay} retry. An expired card is retried on day{" "}
              {EXPIRED_RETRY_DAY} only if the card has been updated. Pick a row to read its email,
              or a stop to see what it is.
            </p>
          </div>
        </div>
      </section>

      <section className="fh-mk-band" id="email">
        <div className="fh-mk-wrap fh-home-sec">
          <div className="fh-home-head">
            <h2 className={H2}>The email your customer gets</h2>
            <p className="fh-copy fh-soft">
              Each decline type gets its own wording. Foxhound&apos;s AI writes every email when it
              is sent, for that customer, in the voice you set.
            </p>
          </div>
          <div className="fh-home-body">
            <EmailSamples />
          </div>
        </div>
      </section>

      <section id="products" className="fh-mk-band">
        <div className="fh-mk-wrap fh-home-sec">
          <div className="fh-home-head">
            <h2 className={H2}>You pay when you recover. Not before.</h2>
            <p className="fh-copy fh-soft">
              Nothing until Foxhound brings money back, and nothing for what Stripe would have
              recovered on its own.
            </p>
          </div>
          <div className="fh-home-body">
            <IndexRows
              rows={PRODUCT_ORDER.map((key) => ({
                to: PRODUCTS[key].href,
                title: PRODUCTS[key].name,
                text: PRODUCTS[key].description,
                end: <PricePlate product={key} />,
              }))}
            />
            <p className="fh-home-thread fh-small fh-soft">
              On the <b>{SAMPLE_PAYMENT.amount}</b> payment: <b>{SAMPLE_PAYMENT.fee}</b> to Foxhound
              and <b>{SAMPLE_PAYMENT.keep}</b> to you, billed once it has stayed paid for{" "}
              {SAMPLE_PAYMENT.holdDays} days.
            </p>
          </div>
          <div className="fh-home-wide">
            <RecoveryCalculator />
          </div>
        </div>
      </section>

      <section className="fh-mk-band">
        <div className="fh-mk-wrap fh-home-sec">
          <div className="fh-home-head">
            <h2 className={H2}>What Foxhound can do in your Stripe account</h2>
            <p className="fh-copy fh-soft">
              It runs inside your Stripe Dashboard. Open an invoice and the recovery steps are
              beside it.
            </p>
          </div>
          <div className="fh-home-body">
            <img
              className="fh-board fh-home-shot"
              src="/home/stripe-panel.webp"
              width={688}
              height={404}
              loading="lazy"
              decoding="async"
              alt="The Foxhound panel beside an invoice in the Stripe Dashboard, listing the failed payment and each recovery step with its date"
            />
            <dl className="fh-mk-rows">
              {STRIPE_ACCESS.map(([term, text]) => (
                <div key={term} className="fh-home-fact">
                  <dt className="fh-body fh-medium fh-text">{term}</dt>
                  <dd className="fh-home-text-3 fh-copy fh-soft">{text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </section>

      <section className="fh-mk-band speakable-faq">
        <div className="fh-mk-wrap fh-home-ask" data-posts={blogPosts.length > 0 ? "" : undefined}>
          <div>
            <h2 className={H2}>Questions</h2>
            <div className="fh-home-faqs">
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
          {blogPosts.length > 0 ? (
            <div>
              <h2 className={H2}>From the blog</h2>
              <ul role="list" className="fh-mk-rows">
                {blogPosts.map((post) => (
                  <li key={post.slug}>
                    <Link to={`/blog/${post.slug}`} className="fh-item-title fh-medium">
                      {post.title}
                    </Link>
                  </li>
                ))}
                <li>
                  <Link to="/blog" className="fh-hover-group fh-small">
                    All articles <Arrow />
                  </Link>
                </li>
              </ul>
            </div>
          ) : null}
        </div>
      </section>

      <section className="fh-mk-band">
        <div className="fh-mk-wrap">
          <div className="fh-home-sign">
            <span className="fh-home-sign-arrow" aria-hidden="true">
              <Arrow />
            </span>
            <div>
              <h2 className="fh-section fh-semibold">Recover your failed payments</h2>
              <p className="fh-body fh-relaxed">
                Install Foxhound from the Stripe App Marketplace. There is no monthly fee, and
                disconnecting Stripe stops it.
              </p>
            </div>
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
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

export const headers = () => publicPageHeaders();
