import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";

import { MarketingPageHeader } from "~/components/marketing-page-header";
import { RebuttalForm } from "~/components/tools/rebuttal-form";
import { ToolCta, ToolReading } from "~/components/tools/tool-parts";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { PUBLIC_TOOLS, TOOL_READING, TOOLS_PATH } from "~/lib/tools/catalog";
import { toolPageMeta } from "~/lib/tools/page-meta";

import type { Route } from "./+types/rebuttal-letter";
import "./styles";

const PATH = "/tools/chargeback-rebuttal-letter";
const TOOL = PUBLIC_TOOLS.find((tool) => tool.path === PATH)!;

export function meta({ loaderData }: Route.MetaArgs) {
  return toolPageMeta(loaderData, {
    title: TOOL.title,
    description:
      "Draft a chargeback rebuttal letter for a Stripe dispute reason and see which evidence fields to fill. A template in the browser, with no account.",
    path: PATH,
  });
}

export const loader = siteUrlLoader;

export default function RebuttalLetterPage() {
  return (
    <div>
      <MarketingPageHeader
        trail={[{ label: "Tools", href: TOOLS_PATH }, { label: "Rebuttal letter" }]}
        title="Chargeback rebuttal letter generator"
        subtext="Pick the Stripe dispute reason, fill in what you know, and copy the letter. Empty fields stay as blanks. Nothing is sent anywhere."
      />
      <div className="fh-mk-body cap-stack" data-gap="8">
        <RebuttalForm />
        <ToolReading links={TOOL_READING[PATH] ?? []} />
        <ToolCta
          title="Foxhound writes the letter from the dispute"
          body="This page is a blank template. It does not see your charges or your Stripe account. Foxhound drafts the evidence from the dispute Stripe opened, the charge, and the recovery history, and a person on your team approves it before anything is submitted."
          to="/product/disputes"
          label="See Disputes"
        />
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
