import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { LegalBody } from "~/components/legal-page";
import { LegalDoc } from "capsomer/react/legal-doc";
import "capsomer/legal-doc.css";
import "capsomer/link.css";
import { policy } from "~/lib/privacy-policy";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { pageMeta } from "~/lib/seo/meta";
import type { Route } from "./+types/privacy";

// The network's one privacy page (Prelum's privacyPolicy).

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Privacy Policy",
    description:
      "Read what Foxhound collects from your Stripe account and your customers, how it uses that data, who processes it, and how to have it deleted.",
    path: "/privacy",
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
