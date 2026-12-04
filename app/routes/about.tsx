import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { organizationJsonLd, SUPPORT_EMAIL } from "~/lib/seo/jsonld";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { marketingMeta } from "~/lib/seo/meta";

import type { Route } from "./+types/about";
import { jsonLd } from "@drdustinedwards/site-helpers/schema";

// The company page with its Organization JSON-LD. Linked from the footer and the header nav.

export function meta({ loaderData }: Route.MetaArgs) {
  return [
    ...marketingMeta({
      title: "About Foxhound",
      description: "Foxhound is run from Texas, on Stripe Connect.",
      path: "/about",
      siteUrl: loaderData?.siteUrl ?? "",
    }),
    ...(loaderData ? [jsonLd(organizationJsonLd(loaderData.siteUrl))] : []),
  ];
}

export const loader = siteUrlLoader;

export default function AboutPage() {
  return (
    <div>
      {/* div, not main: marketing.tsx already renders this page's one main landmark. */}
      <div className="fh-mk-narrow">
        <MarketingPageHeader title="Held to Stripe's own numbers" inColumn />
        <div className="cap-stack fh-body fh-relaxed fh-soft" data-gap="6">
          <p>
            Foxhound started as a rebuild of an earlier payment recovery product, this time built
            around a stricter promise: Foxhound only earns money when it creates money the merchant
            can verify they would not otherwise have.
          </p>
          <p>
            That promise shows up in the product, not just the pricing page. Every billed dollar
            links back to the evidence that earned it, a retry that succeeded, an email that was
            actually clicked, a card that was actually updated. Recoveries Stripe&apos;s own tools
            would have gotten anyway are recorded and shown for free. Dispute evidence is drafted
            automatically, but nothing reaches Stripe without a person&apos;s approval: they sign
            off on each dispute, or turn on auto-submit themselves, and it is off by default.
          </p>
          <p>
            Foxhound is run from Texas under US law. It is built on Stripe Connect, runs on
            Cloudflare Workers, and does not store card numbers.
          </p>
          <p>
            Questions, bug reports, or just curious how something works: reach out at{" "}
            <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
          </p>
        </div>
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
