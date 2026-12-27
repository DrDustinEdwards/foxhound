import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { CopyButton } from "capsomer/react/copy";
import "capsomer/copy.css";
import { Link } from "capsomer/react/link";

import { MarketingPageHeader } from "~/components/marketing-page-header";
import { organizationJsonLd } from "~/lib/seo/jsonld";
import { BUSINESS_PHONE, BUSINESS_PHONE_HREF } from "@dustinedwards/site-runtime/business";
import { SUPPORT_EMAIL } from "~/lib/constants";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { pageMeta } from "~/lib/seo/meta";

import type { Route } from "./+types/contact";

// One page that says where to write and what to put in the message, so a merchant gets an answer without a second round of email. The address is SUPPORT_EMAIL, never retyped.

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(
    loaderData,
    {
      title: "Contact",
      description: `Email Foxhound support at ${SUPPORT_EMAIL} for billing, account, and recovery questions.`,
      path: "/contact",
    },
    (url) => [organizationJsonLd(url)],
  );
}

export const loader = siteUrlLoader;

export default function ContactPage() {
  return (
    <div>
      {/* div, not main: marketing.tsx already renders this page's one main landmark. */}
      <MarketingPageHeader title="Contact Support" />
      <div className="fh-mk-body fh-mk-body-wide">
        <div className="fh-contact fh-body fh-relaxed fh-soft">
          <div className="cap-stack" data-gap="4">
            <p className="fh-contact-address fh-text">
              <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
            </p>
            <div>
              <CopyButton
                size="xs"
                {...{ command: "--copy", commandfor: "support-address" }}
                data-island="copy"
                text={SUPPORT_EMAIL}
              >
                Copy address
              </CopyButton>
              <data id="support-address" value={SUPPORT_EMAIL} hidden>
                {SUPPORT_EMAIL}
              </data>
            </div>
            <p className="fh-contact-address fh-text">
              <a href={BUSINESS_PHONE_HREF}>{BUSINESS_PHONE}</a>
            </p>
            <p>We answer within 24 hours on business days.</p>
          </div>
          <div className="cap-stack" data-gap="6">
            <div>
              <h2 className="fh-mb-3 fh-subhead fh-medium fh-text">What to Include</h2>
              <ul className="fh-contact-list">
                <li>Write from the email address on your Foxhound account.</li>
                <li>
                  For a payment, its Stripe invoice ID (<code className="fh-mono">in_</code>) or
                  payment ID (<code className="fh-mono">pi_</code>).
                </li>
                <li>
                  For a dispute, its Stripe dispute ID (<code className="fh-mono">du_</code>).
                </li>
              </ul>
            </div>
            <div>
              <h2 className="fh-mb-3 fh-subhead fh-medium fh-text">Other Places to Look</h2>
              <ul className="fh-contact-list">
                <li>
                  The <Link to="/docs">documentation</Link> has{" "}
                  <Link to="/docs/recovery">troubleshooting for recovery</Link>.
                </li>
                <li>
                  <Link to="/security">Security</Link> says how to report a security issue.
                </li>
                <li>
                  <Link to="/accessibility">Accessibility</Link> says how to report an accessibility
                  problem.
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
