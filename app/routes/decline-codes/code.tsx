import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { Pill } from "capsomer/react/status";
import "capsomer/status.css";
import { ButtonLink, Link } from "capsomer/react/link";

import { BADGE_PILL } from "~/lib/recovery/labels";
import { Faq } from "capsomer/react/faq";
import "capsomer/disclosure.css";
import "capsomer/faq.css";
import { CARD, CARD_MD } from "~/components/marketing-card";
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

import type { Route } from "./+types/code";
import "capsomer/button.css";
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
  if (!loaderData) return [{ title: "Decline code - Foxhound" }];
  const { view } = loaderData;
  return pageMeta(loaderData, {
    title: `${view.displayName} decline code: meaning and fix (${view.code})`,
    description: `What "${view.displayName}" means on a declined card, why it happens and how to fix it. Stripe decline code ${view.code}.`,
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
        trail={[{ label: "Decline codes", href: DECLINE_CODES_PATH }, { label: view.displayName }]}
        title={view.displayName}
        subtext={<CodeText text={content.meaning} />}
      />
      <div className="fh-mk-body">
        <div className="cap-cluster fh-mb-7" data-gap="3">
          <span className="cap-pill fh-mono fh-regular" data-variant="outline" data-tone="muted">
            {view.code}
          </span>
          <Pill {...BADGE_PILL[categoryBadgeTone(view.category)]}>
            {CATEGORY_STATUS_LABEL[view.category]}
          </Pill>
        </div>

        <section className="fh-mb-7-5">
          <h2 className="fh-code-title fh-title fh-medium fh-text">Why it happens</h2>
          <p className="fh-body fh-relaxed fh-soft">
            <CodeText text={content.whyItHappens} />
          </p>
        </section>

        <section className="fh-mb-7-5">
          <h2 className="fh-code-title fh-title fh-medium fh-text">Can a retry fix it?</h2>
          <p className="fh-body fh-relaxed fh-soft">
            <CodeText text={content.howToFix} />
          </p>
          {content.guide ? (
            <p className="fh-body fh-relaxed fh-soft">
              <Link to={`/blog/${content.guide}`}>Read the full guide to {view.code}</Link>
            </p>
          ) : null}
        </section>

        <section className={`fh-mb-7-5 ${CARD_MD}`}>
          <div className="cap-panel-body">
            <div>
              <h2 className="fh-code-title fh-title fh-medium fh-text">How Foxhound recovers it</h2>
              <p className="fh-body fh-relaxed fh-soft">{recoveryApproach(view)}</p>
              <p className="fh-body fh-relaxed fh-soft">
                <Link to="/blog/stripe-failed-payment-recovery">
                  How Stripe failed payment recovery works
                </Link>
              </p>
            </div>
          </div>
        </section>

        <section className="fh-mb-7-5">
          <h2 className="fh-mb-5 fh-title fh-medium fh-text">Questions</h2>
          <Faq
            variant="cards"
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
        </section>

        {related.length > 0 ? (
          <section className="fh-mb-7-5">
            <h2 className="fh-mb-4 fh-title fh-medium fh-text">Related decline codes</h2>
            <ul className="fh-small fh-relaxed">
              {related.map((other) => (
                <li key={other.code}>
                  <Link to={declineCodePath(other.code)}>{other.displayName}</Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <div className={`${CARD} fh-center`}>
          <div className="cap-panel-body">
            <div>
              <p className="fh-code-text fh-body fh-medium fh-text">
                See what this looks like on your account
              </p>
              <p className="fh-mb-5-5 fh-small fh-soft">
                The free audit shows what failed and why, which cards are expiring and where your
                disputes stand, no signup required.
              </p>
              <ButtonLink to="/audit" variant="primary">
                Run your free audit
              </ButtonLink>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();

/** The content's `code` spans (a decline code's name, written in backticks) as code, the rest as text. */
function CodeText({ text }: { text: string }) {
  return text.split("`").map((part, i) =>
    i % 2 ? (
      <code key={i} className="fh-mono fh-text">
        {part}
      </code>
    ) : (
      part
    ),
  );
}
