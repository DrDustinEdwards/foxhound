import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { StatementChecker } from "~/components/tools/statement-checker";
import { ToolReading } from "~/components/tools/tool-parts";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { PUBLIC_TOOLS, TOOL_READING, TOOLS_PATH } from "~/lib/tools/catalog";
import { toolPageMeta } from "~/lib/tools/page-meta";

import type { Route } from "./+types/statement-descriptor";
import "./styles";

const PATH = "/tools/statement-descriptor";
const TOOL = PUBLIC_TOOLS.find((tool) => tool.path === PATH)!;

export function meta({ loaderData }: Route.MetaArgs) {
  return toolPageMeta(loaderData, {
    title: TOOL.title,
    description:
      "Check a Stripe statement descriptor, prefix, and suffix against the length, character, and suffix rules, and preview the card line.",
    path: PATH,
  });
}

export const loader = siteUrlLoader;

export default function StatementDescriptorPage() {
  return (
    <div>
      <MarketingPageHeader
        trail={[{ label: "Tools", href: TOOLS_PATH }, { label: "Statement descriptor" }]}
        title="Stripe statement descriptor checker"
        subtext="Type a statement descriptor. Each Stripe rule is marked pass or fail."
      />
      <div className="fh-mk-body fh-mk-body-wide">
        <StatementChecker />
        <div className="fh-tool-notes">
          <p className="fh-small fh-soft">
            The rules come from the{" "}
            <a href="https://docs.stripe.com/get-started/account/statement-descriptors">
              Stripe statement descriptor guide
            </a>
            . The issuer decides what prints on the statement.
          </p>
          <ToolReading links={TOOL_READING[PATH] ?? []} />
        </div>
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
