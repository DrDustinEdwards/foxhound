import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";

import { MarketingPageHeader } from "~/components/marketing-page-header";
import { DunningForm } from "~/components/tools/dunning-form";
import { ToolCta, ToolReading } from "~/components/tools/tool-parts";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { PUBLIC_TOOLS, TOOL_READING, TOOLS_PATH } from "~/lib/tools/catalog";
import { toolPageMeta } from "~/lib/tools/page-meta";

import type { Route } from "./+types/dunning-sequence";
import "./styles";

const PATH = "/tools/dunning-email-sequence";
const TOOL = PUBLIC_TOOLS.find((tool) => tool.path === PATH)!;

export function meta({ loaderData }: Route.MetaArgs) {
  return toolPageMeta(loaderData, {
    title: TOOL.title,
    description:
      "Write a short dunning email sequence for a Stripe decline category and a tone. Templates run in the browser, with no account.",
    path: PATH,
  });
}

export const loader = siteUrlLoader;

export default function DunningSequencePage() {
  return (
    <div>
      <MarketingPageHeader
        trail={[{ label: "Tools", href: TOOLS_PATH }, { label: "Dunning emails" }]}
        title="Dunning email sequence generator"
        subtext="Pick the company name, a tone, and the same decline category Foxhound uses on the decline code pages. Copy the emails."
      />
      <div className="fh-mk-body cap-stack" data-gap="8">
        <DunningForm />
        <ToolReading links={TOOL_READING[PATH] ?? []} />
        <ToolCta
          title="Foxhound writes these from the failed payment"
          body="These are fill-in templates. Foxhound writes the email in your brand voice for the decline on that payment, and it sends the note only when a retry has not already collected the money."
          to="/product/recovery"
          label="See Recovery"
        />
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
