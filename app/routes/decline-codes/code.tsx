import { SERP_TITLE, serpWidth } from "@drdustinedwards/site-helpers/head";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { Pill } from "capsomer/react/status";
import "capsomer/status.css";
import { Link } from "capsomer/react/link";

import { BADGE_PILL } from "~/lib/recovery/labels";
import { AUDIT_LOOKBACK_DAYS } from "~/lib/constants";
import { CodeText } from "~/components/code-text";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { redirect } from "react-router";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import {
  DECLINE_CODES_PATH,
  declineCodePath,
  getDeclineCodeView,
  relatedDeclineCodes,
} from "~/lib/decline-codes/codes";
import { DECLINE_CONTENT } from "~/lib/decline-codes/content";
import {
  CATEGORY_STATUS_LABEL,
  categoryBadgeTone,
  recoveryApproach,
} from "~/lib/decline-codes/presentation";
import { siteUrl } from "~/lib/seo/jsonld";
import { pageMeta } from "~/lib/seo/meta";

import { Closing, Questions } from "~/components/home-parts";
import type { Route } from "./+types/code";
import "capsomer/panel.css";
import "~/reference.css";

// Templated page for a single Stripe decline code. Category and retryability are read from app/lib/decline-codes/codes.ts, which calls the recovery engine's own functions; nothing here assigns a category. Sections: What it means / Why it happens / How to fix / How Foxhound recovers it / FAQ.
export function loader({ params, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const view = getDeclineCodeView(params.code);
  if (!view) {
    // These pages were first published with underscores, and search engines still hold those addresses.
    const hyphenated = getDeclineCodeView(params.code.replaceAll("_", "-"));
    if (hyphenated) throw redirect(declineCodePath(hyphenated.code), 301);
    throw new Response("Not found", { status: 404 });
  }
  const content = DECLINE_CONTENT[view.code];
  return { siteUrl: siteUrl(env), view, content, related: relatedDeclineCodes(view) };
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [{ title: "Decline Code - Foxhound" }];
  const { view } = loaderData;
  const named = `${view.displayName} (${view.code}) Decline Code`;
  return pageMeta(loaderData, {
    // The longest names do not fit a search result with the code beside them, and the code is what people search for.
    title: serpWidth(named, SERP_TITLE.font) <= SERP_TITLE.px ? named : `${view.code} Decline Code`,
    description: `What the Stripe decline code ${view.code} means, why it happens, and how to fix the payment.`,
    path: declineCodePath(view.code),
  });
}

export default function DeclineCodePage({ loaderData }: Route.ComponentProps) {
  const { view, content, related } = loaderData;

  return (
    // Capsomer's amber family with Foxhound's own neutrals (.fh-cap, as /blog):
    // the pills, panels, FAQ, button and focus ring read the family.
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader
        trail={[{ label: "Decline Codes", href: DECLINE_CODES_PATH }, { label: view.displayName }]}
        title={view.displayName}
        subtext={<CodeText text={content.meaning} />}
      />
      <div className="fh-mk-body fh-mk-body-wide fh-code-layout">
        <div>
          <div className="cap-cluster fh-mb-7" data-gap="3">
            <span className="cap-pill fh-mono fh-regular" data-variant="outline" data-tone="muted">
              {view.code}
            </span>
            <Pill {...BADGE_PILL[categoryBadgeTone(view.category)]}>
              {CATEGORY_STATUS_LABEL[view.category]}
            </Pill>
          </div>

          <section className="fh-mb-7-5">
            <h2 className="fh-code-title fh-title fh-medium fh-text">Why It Happens</h2>
            <p className="fh-body fh-relaxed fh-soft">
              <CodeText text={content.whyItHappens} />
            </p>
          </section>

          <section className="fh-mb-7-5">
            <h2 className="fh-code-title fh-title fh-medium fh-text">Can a Retry Fix It?</h2>
            <p className="fh-body fh-relaxed fh-soft">
              <CodeText text={content.howToFix} />
            </p>
            {content.guide ? (
              <p className="fh-body fh-relaxed fh-soft">
                <Link to={`/blog/${content.guide}`}>Read the full guide to {view.code}</Link>
              </p>
            ) : null}
          </section>

          <section className="fh-mb-7-5">
            <h2 className="fh-code-title fh-title fh-medium fh-text">How Foxhound Recovers It</h2>
            <p className="fh-body fh-relaxed fh-soft">{recoveryApproach(view)}</p>
            <p className="fh-body fh-relaxed fh-soft">
              <Link to="/blog/stripe-failed-payment-recovery">
                How Stripe failed payment recovery works
              </Link>
            </p>
          </section>
        </div>
        {related.length > 0 ? (
          <section>
            <h2 className="fh-mb-4 fh-title fh-medium fh-text">Related Decline Codes</h2>
            <ul className="fh-small fh-relaxed">
              {related.map((other) => (
                <li key={other.code}>
                  <Link to={declineCodePath(other.code)}>{other.displayName}</Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
      <section className="fh-mk-band-short">
        <div className="fh-mk-wrap">
          <Questions
            name="decline-code-faq"
            items={content.faqs.map((f) => ({
              question: f.question.replaceAll("`", ""),
              answer: (
                <p>
                  <CodeText text={f.answer} />
                </p>
              ),
            }))}
          />
        </div>
      </section>
      <Closing
        title="See the Declines in Your Stripe Account"
        text={`The free audit shows what failed in your last ${AUDIT_LOOKBACK_DAYS} days. No Foxhound account needed.`}
        lead="audit"
      />
    </div>
  );
}

export const headers = () => publicPageHeaders();
