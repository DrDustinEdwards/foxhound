import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { LegalBody } from "~/components/legal-page";
import { LegalDoc } from "capsomer/react/legal-doc";
import "capsomer/legal-doc.css";
import "capsomer/link.css";
import { policy } from "~/lib/privacy-policy";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { marketingMeta } from "~/lib/seo/meta";
import type { Route } from "./+types/privacy";

// The network's one privacy page (Prelum's privacyPolicy); Foxhound's facts are in ~/lib/privacy-policy.

export function meta({ loaderData }: Route.MetaArgs) {
  return marketingMeta({
    title: "Privacy Policy",
    description: "Privacy policy for Foxhound, the payment recovery platform for Stripe merchants.",
    path: "/privacy",
    siteUrl: loaderData?.siteUrl ?? "",
  });
}

export const loader = siteUrlLoader;

export default function PrivacyPage() {
  return (
    <LegalBody>
      <LegalDoc title={policy.title} updated={policy.updated} sections={policy.sections} />
    </LegalBody>
  );
}

export const headers = () => publicPageHeaders();
