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
        subtext="Pick the Stripe dispute reason and fill in what you know. Empty fields stay as blanks. Nothing is sent anywhere."
      />
      <div className="fh-mk-body fh-mk-body-wide">
        <RebuttalForm />
        <div className="fh-tool-notes">
          <ToolReading links={TOOL_READING[PATH] ?? []} />
          <ToolCta
            title="Foxhound writes the letter from the dispute"
            body="This page is a blank template. Foxhound drafts the evidence from the dispute and the charge. You approve it before it is submitted."
            to="/product/disputes"
            label="See Disputes"
          />
        </div>
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
