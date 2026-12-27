import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { STRIPE_APP_LISTING_URL, SUPPORT_EMAIL } from "~/lib/constants";
import { RECOVERY_FEE } from "~/lib/marketing/home-copy";
import { organizationJsonLd } from "~/lib/seo/jsonld";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { pageMeta } from "~/lib/seo/meta";

import type { Route } from "./+types/about";

// The company page with its Organization JSON-LD. Linked from the footer and the header nav.

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(
    loaderData,
    {
      title: "About Foxhound",
      description:
        "Foxhound is an automated service built for Foxing creators. Any Stripe merchant can install it as a Stripe App.",
      path: "/about",
    },
    (url) => [organizationJsonLd(url)],
  );
}

export const loader = siteUrlLoader;

export default function AboutPage() {
  return (
    <div>
      {/* div, not main: marketing.tsx already renders this page's one main landmark. */}
      <MarketingPageHeader title="About Foxhound" />
      <div className="fh-mk-body">
        <div className="cap-stack fh-body fh-relaxed fh-soft" data-gap="6">
          <p>
            Foxing (<a href="https://foxing.app">foxing.app</a>) is a reading app where writers and
            book club leaders are paid by readers through Stripe. Foxhound is an automated service
            built for those creators. It is also a Stripe App that any Stripe merchant can install
            from the{" "}
            <a href={STRIPE_APP_LISTING_URL} rel="external">
              Stripe App Marketplace
            </a>
            .
          </p>
          <p>
            When a payment fails, Foxhound retries the card and emails the customer. The sequence
            depends on why the payment failed. When a chargeback comes in, Foxhound drafts a
            response. Nothing goes to the bank without your approval unless you turn on auto-submit.
          </p>
          <p>
            Foxhound charges {RECOVERY_FEE} of what it recovers or wins and nothing otherwise. If
            Stripe recovers a payment on its own, Foxhound shows it and never bills for it.
          </p>
          <p>
            Foxhound is part of Foxing LLC. The company is based in Texas, US. Foxhound stores no
            card numbers.
          </p>
          <p>
            If you have questions, email{" "}
            <a className="fh-nowrap" href={`mailto:${SUPPORT_EMAIL}`}>
              {SUPPORT_EMAIL}
            </a>
            .
          </p>
        </div>
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
