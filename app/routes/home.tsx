import { pageMeta } from "~/lib/seo/meta";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import "capsomer/panel.css";
import "capsomer/status.css";
import "capsomer/button.css";
import "capsomer/disclosure.css";
import "capsomer/source-line.css";
// Capsomer's tokens and the amber family (capbase layer), which every part on this page reads. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";
import { Link, ButtonLink } from "capsomer/react/link";
import { Hero } from "capsomer/react/hero";
import "capsomer/hero.css";
import { EmailSamples } from "~/components/email-samples";
import { CTA_BUTTON } from "~/components/marketing-card";
import { HeroPanel } from "~/components/hero-panel";
import { OneTimeLine, PaymentLine, ScheduleChart } from "~/components/route-lines";
import { RecoveryCalculator } from "~/components/recovery-calculator";
import { getDb } from "~/db";
import { AUDIT_LOOKBACK_DAYS, STRIPE_APP_LISTING_URL } from "~/lib/constants";
import { getFeaturedPost, listLivePosts } from "~/lib/blog/queries.server";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { turnstileSiteKey } from "@dustinedwards/site-runtime/turnstile";
import { blogStripCards } from "~/lib/marketing/blog-strip";
import {
  BILLING_FAQ_QUESTION,
  FAQS,
  HOME_META_DESCRIPTION,
  HOME_TITLE,
  RECOVERY_FEE,
  HERO_FACTS,
} from "~/lib/marketing/home-copy";
import {
  faqPageJsonLd,
  organizationJsonLd,
  siteUrl,
  softwareApplicationJsonLd,
  speakableWebPageJsonLd,
  websiteJsonLd,
} from "~/lib/seo/jsonld";
import type { Route } from "./+types/home";
import {
  HOW_IT_WORKS,
  HomeInsideStripe,
  BILLING_ANSWER,
  H2,
  HomeBlogStrip,
  HomeDisputes,
} from "~/components/home-parts";
import "~/home.css";
import "~/home-motion.css";

// The marketing home page, about the Stripe app, in order: the hero, how it works, where it shows in Stripe, the schedules, a sample email, the calculator, the FAQ and the closing block. Copy, and every number in it read from the engine, is in lib/marketing/home-copy.ts.

export function meta({ loaderData }: Route.MetaArgs) {
  // JSON-LD: Organization, SoftwareApplication, the Speakable WebPage, the WebSite and the FAQ. Every URL comes from the loader's siteUrl.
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
      faqPageJsonLd(url, "/", FAQS),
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
  return { siteUrl: siteUrl(env), blogPosts, botCheckKey: turnstileSiteKey(env) };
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
                Recover failed payments
                <br />
                <span className="fh-brand">without leaving Stripe</span>
              </>
            }
            lead={
              <>
                Foxhound retries the card and emails your customer based on why the payment failed.
                It drafts your chargeback responses too. You pay{" "}
                <span className="fh-mono fh-text">{RECOVERY_FEE}</span> of what it recovers or wins.
                If nothing comes back, you pay nothing.
              </>
            }
            actions={
              <>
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
                    Free failed-payment audit
                  </ButtonLink>
                </div>
                <p className="fh-home-audit fh-small fh-soft">
                  <span>
                    The free audit shows what failed in your last {AUDIT_LOOKBACK_DAYS} days.
                  </span>{" "}
                  <span>It needs no Foxhound account.</span>
                </p>
              </>
            }
            aside={<HeroPanel />}
          />
          <ul role="list" className="fh-home-facts fh-small fh-soft">
            {HERO_FACTS.map((fact) => (
              <li key={fact.text}>{fact.to ? <Link to={fact.to}>{fact.text}</Link> : fact.text}</li>
            ))}
          </ul>
        </div>
      </div>

      {/* How it works */}
      <section className="fh-mk-band-short speakable-how-it-works">
        <div className="fh-mk-wrap">
          {/* The three steps beside one sample payment that shows them. */}
          <div className="fh-home-how">
            <div>
              <h2 className={`fh-mb-7 ${H2}`}>How it works</h2>
              <ol className="fh-home-how-steps">
                {HOW_IT_WORKS.map((s) => (
                  <li key={s.title}>
                    <div className="fh-mb-2 fh-body fh-medium fh-text">{s.title}</div>
                    <p className="fh-home-text-3 fh-copy fh-soft">{s.body}</p>
                  </li>
                ))}
              </ol>
            </div>
            <PaymentLine />
          </div>
        </div>
      </section>

      <HomeInsideStripe />

      {/* The schedules as lines with stops */}
      <section className="fh-mk-band-short">
        <div className="fh-mk-wrap">
          <h2 className={`fh-mb-6 ${H2}`}>Recovery schedules</h2>
          <ScheduleChart />
          <p className="fh-home-note fh-copy fh-soft">
            Every Stripe decline code fits one of these six schedules.{" "}
            <Link to="/decline-codes">Look up a decline code</Link>.
          </p>
        </div>
      </section>

      {/* One-time payments: emails only, followed down one sample to the payment */}
      <section className="fh-mk-band-short">
        <div className="fh-mk-wrap">
          <div className="fh-home-how">
            <div>
              <h2 className={`fh-mb-6 ${H2}`}>One-time payments</h2>
              <p className="fh-copy fh-soft">
                A failed Checkout or Payment Link payment gets up to three emails. Each has a link
                to finish paying. Foxhound never retries the card.
              </p>
            </div>
            <OneTimeLine />
          </div>
        </div>
      </section>

      <HomeDisputes />

      {/* Email generator */}
      <section className="fh-mk-band">
        <div className="fh-mk-wrap">
          {/* The sample runs its own prompt on its own model (MODEL_MARKETING_EMAIL_SAMPLE) for a fictional customer, so the copy never calls it the product's own email. */}
          <div className="fh-home-how">
            <div>
              <h2 className={`fh-mb-6 ${H2}`}>Recovery emails</h2>
              <p className="fh-copy fh-soft">
                Foxhound writes each email for that customer. Every email has a link to update their
                card.
              </p>
            </div>
            <EmailSamples botCheckKey={loaderData.botCheckKey} />
          </div>
        </div>
      </section>

      {/* Calculator */}
      <section className="fh-home-band-2">
        <div className="fh-mk-wrap">
          <RecoveryCalculator
            heading={<h2 className={`fh-mb-7 ${H2}`}>Estimate your monthly recovery</h2>}
          />
        </div>
      </section>

      <section className="fh-mk-band-short speakable-faq">
        <div className="fh-mk-wrap">
          <div className="fh-home-how fh-home-faq">
            <h2 className={H2}>Questions</h2>
            <div>
              {FAQS.map((faq, index) => (
                <details key={faq.question} name="home-faq" open={index === 0}>
                  <summary className="fh-body fh-medium fh-text">{faq.question}</summary>
                  <p className="fh-home-text-6 fh-copy fh-soft">
                    {faq.question === BILLING_FAQ_QUESTION ? BILLING_ANSWER : faq.answer}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* From the blog: featured first, then the two latest, each a title and its summary. */}
      <HomeBlogStrip blogPosts={blogPosts} />

      <section className="fh-home-close">
        <div className="fh-mk-wrap fh-home-close-row">
          <div>
            <h2 className={`fh-mb-3 ${H2}`}>Start with the payments that already failed</h2>
            <p className="fh-copy fh-soft">
              Install Foxhound. It reads in your last 30 days of failed payments and disputes.
            </p>
          </div>
          <div className="fh-home-close-actions">
            <div className="fh-density" data-density="comfortable">
              <ButtonLink
                href={STRIPE_APP_LISTING_URL}
                away
                className={CTA_BUTTON}
                variant="primary"
                size="lg"
              >
                Install from Stripe
              </ButtonLink>
            </div>
            <Link to="/demos/recovery" rel="nofollow">
              See the Recovery demo
            </Link>
            <Link to="/demos/disputes" rel="nofollow">
              See the Disputes demo
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

export const headers = () => publicPageHeaders();
