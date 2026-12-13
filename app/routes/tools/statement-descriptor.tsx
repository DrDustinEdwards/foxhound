import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { Link } from "capsomer/react/link";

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
        subtext="Paste the statement descriptor, and a shortened prefix and dynamic suffix if you use them. Each Stripe rule is marked pass or fail."
      />
      <div className="fh-mk-body cap-stack" data-gap="8">
        <StatementChecker />
        <p className="fh-small fh-soft">
          Rules follow{" "}
          <a href="https://docs.stripe.com/get-started/account/statement-descriptors">
            Stripe's statement descriptor guide
          </a>
          . The issuer still decides what prints on the statement. A worked repair is in the posts
          below, and the account setting itself is described on{" "}
          <Link to="/blog/stripe-billing-descriptor">the billing descriptor guide</Link>.
        </p>
        <ToolReading links={TOOL_READING[PATH] ?? []} />
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
