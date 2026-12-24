import { pageMeta } from "~/lib/seo/meta";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import "capsomer/panel.css";
import "capsomer/status.css";
import "capsomer/button.css";
import "capsomer/disclosure.css";
import "capsomer/source-line.css";
// Capsomer's tokens and the amber family (capbase layer), which every part on this page reads. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";
import { AwayLink, Link, ButtonLink } from "capsomer/react/link";
import { CtaBand } from "capsomer/react/cta-band";
import { Hero } from "capsomer/react/hero";
import "capsomer/cta-band.css";
import "capsomer/hero.css";
import { EmailSamples } from "~/components/email-samples";
import { ConnectStripeAction } from "~/components/marketing-card";
import { RecoveryQueueDemo } from "~/components/recovery-queue-demo";
import { PaymentLine, ScheduleChart } from "~/components/route-lines";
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
  INSIDE_STRIPE,
  HOME_META_DESCRIPTION,
  HOME_TITLE,
  MATURITY_DAYS,
  RECOVERY_FEE,
} from "~/lib/marketing/home-copy";
import {
  organizationJsonLd,
  siteUrl,
  softwareApplicationJsonLd,
  speakableWebPageJsonLd,
  websiteJsonLd,
} from "~/lib/seo/jsonld";
import type { Route } from "./+types/home";
import { Arrow, HOW_IT_WORKS, BILLING_ANSWER, H2, HomeBlogStrip } from "~/components/home-parts";
import "~/home.css";

// The marketing home page, about the Stripe app, in order: the hero, how it works, where it shows in Stripe, the schedules, a sample email, the calculator, the FAQ and the closing block. Copy, and every number in it read from the engine, is in lib/marketing/home-copy.ts.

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
      {/* 1. Hero */}
      <div className="fh-home-band speakable-hero">
        <div className="fh-mk-wrap">
          <Hero
            className="fh-home-hero"
            title={
              <>
                You pay when
                <br />
                you recover.
                <br />
                <span className="fh-brand">Not before.</span>
              </>
            }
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
              </div>
            }
            aside={<RecoveryQueueDemo />}
          />

          <p className="fh-home-block-3 fh-center">
            <AwayLink href={STRIPE_APP_LISTING_URL} className="fh-home-link-2 fh-mono fh-caption">
              On the Stripe App Marketplace
            </AwayLink>
          </p>
        </div>
      </div>

      {/* How it works */}
      <section className="fh-mk-band-short speakable-how-it-works">
        <div className="fh-mk-wrap">
          <div>
            <div className="fh-mb-8 fh-center">
              <h2 className={H2}>How it works</h2>
            </div>
          </div>
          {/* One sample payment along its line, beside the three steps it shows. */}
          <div className="fh-home-how">
            <PaymentLine />
            {/* Plain steps: the payment is this section's one line. */}
            <ol className="fh-home-how-steps">
              {HOW_IT_WORKS.map((s) => (
                <li key={s.title}>
                  <div className="fh-mb-3 fh-body fh-medium fh-text">{s.title}</div>
                  <p className="fh-home-text-3 fh-copy fh-soft">{s.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      {/* Where the app shows up in the Stripe Dashboard: stripe-app/stripe-app.json lists these four views. */}
      <section className="fh-mk-band-short">
        <div className="fh-mk-wrap">
          <div className="fh-mb-7-5 fh-center">
            <h2 className={H2}>Inside your Stripe Dashboard</h2>
          </div>
          <figure className="fh-home-inside-shot">
            <picture>
              <source
                media="(width < 40rem)"
                srcSet="/stripe-invoice-panel-phone.webp"
                width={398}
                height={724}
              />
              <img
                src="/stripe-invoice-panel.webp"
                alt="The Foxhound recovery panel on a Stripe invoice page, listing the retry and email steps for a failed $29.00 payment."
                width={1488}
                height={724}
                loading="lazy"
                decoding="async"
              />
            </picture>
            <figcaption className="fh-caption fh-quiet">
              The Foxhound panel on an invoice, in a Stripe test account.
            </figcaption>
          </figure>
          <dl className="fh-home-inside">
            {INSIDE_STRIPE.map((row) => (
              <div key={row.place}>
                <dt className="fh-body fh-medium fh-text">{row.place}</dt>
                <dd className="fh-copy fh-soft">{row.shows}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* The schedules as lines with stops */}
      <section className="fh-mk-band-short">
        <div className="fh-mk-wrap">
          <div className="fh-mb-7-5 fh-center">
            <h2 className={H2}>Recovery schedules</h2>
          </div>
          <ScheduleChart />
        </div>
      </section>

      {/* Email generator */}
      <section className="fh-mk-band">
        <div className="fh-mk-wrap">
          <div>
            <div className="fh-mb-7-5 fh-center">
              {/* The sample runs its own prompt on its own model (MODEL_MARKETING_EMAIL_SAMPLE) for a fictional customer, so the copy never calls it the product's own email. */}
              <h2 className={H2}>What a Foxhound recovery email looks like</h2>
            </div>
          </div>
          <div className="fh-home-wrap-2">
            <EmailSamples />
          </div>
        </div>
      </section>

      {/* Calculator */}
      <section className="fh-home-band-2">
        <div className="fh-mk-wrap">
          <div>
            <div className="fh-mb-7-5 fh-center">
              <h2 className={H2}>What failed payments cost you</h2>
            </div>
          </div>
          <div className="fh-home-wrap-2">
            <RecoveryCalculator />
          </div>
        </div>
      </section>

      <section className="fh-mk-band-short speakable-faq">
        <div className="fh-mk-wrap-text">
          <div>
            <div className="fh-mb-8 fh-center">
              <h2 className={H2}>Common questions</h2>
            </div>
          </div>
          <ul className="cap-stack" data-gap="4">
            {FAQS.map((faq) => (
              <li key={faq.question}>
                <div>
                  <details
                    className="fh-home-block-13 cap-disclosure"
                    data-variant="card"
                    name="home-faq"
                  >
                    <summary>{faq.question}</summary>
                    <div className="cap-disclosure-body">
                      <p className="fh-home-text-6 fh-copy fh-soft">
                        {faq.question === BILLING_FAQ_QUESTION ? BILLING_ANSWER : faq.answer}
                      </p>
                    </div>
                  </details>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* From the blog: featured first, then the two latest, each a Capsomer panel with a tag, and the title. */}
      <HomeBlogStrip blogPosts={blogPosts} />

      <CtaBand
        quiet
        className="fh-closing-band fh-closing-home"
        title="Recover your failed payments"
        actions={
          <>
            <ConnectStripeAction />
            <Link
              to="/demos/recovery"
              rel="nofollow"
              className="fh-mk-quiet-link fh-hover-group fh-copy fh-soft"
            >
              View Recovery demo <Arrow />
            </Link>
            <Link
              to="/demos/disputes"
              rel="nofollow"
              className="fh-mk-quiet-link fh-hover-group fh-copy fh-soft"
            >
              View Disputes demo <Arrow />
            </Link>
          </>
        }
      >
        Install the Foxhound app from Stripe and it starts on your next failed payment or dispute.
        No setup fee, no card.
      </CtaBand>
    </div>
  );
}

export const headers = () => publicPageHeaders();
