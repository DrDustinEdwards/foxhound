import { useState } from "react";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { CopyButton } from "capsomer/react/copy";
import { TextField } from "capsomer/react/field";
import { Link } from "capsomer/react/link";

import { MarketingPageHeader } from "~/components/marketing-page-header";
import { requireTool, TOOLS_INDEX_PATH } from "~/lib/marketing/tools/catalog";
import {
  checkDescriptor,
  RULE_GROUPS,
  ruleStatusWord,
  type DescriptorReport,
} from "~/lib/marketing/tools/descriptor";
import { organizationJsonLd, webApplicationJsonLd } from "~/lib/seo/jsonld";
import { pageMeta } from "~/lib/seo/meta";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";

import "capsomer/button.css";
import "capsomer/copy.css";
import "capsomer/field.css";
import "capsomer/panel.css";
import "~/site-header.css";
import "~/tools.css";

import type { Route } from "./+types/descriptor";

const PAGE = requireTool("/tools/statement-descriptor");
const STRIPE_RULES = "https://docs.stripe.com/get-started/account/statement-descriptors";

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(
    loaderData,
    { title: PAGE.title, description: PAGE.description, path: PAGE.path },
    (url) => [
      organizationJsonLd(url),
      webApplicationJsonLd(url, {
        name: PAGE.title,
        description: PAGE.description,
        path: PAGE.path,
      }),
    ],
  );
}

export const loader = siteUrlLoader;

function RuleGroups({ report }: { report: DescriptorReport }) {
  return (
    <div className="cap-stack" data-gap="6">
      {RULE_GROUPS.map((group) => (
        <section key={group.id}>
          <h2 className="fh-mb-2 fh-subhead fh-medium fh-text">{group.title}</h2>
          <div>
            {report.rules
              .filter((rule) => rule.group === group.id)
              .map((rule) => (
                <div
                  key={rule.id}
                  className="fh-tool-rule"
                  data-rule={rule.id}
                  data-status={rule.status}
                >
                  <div data-rule-status className="fh-mono fh-tiny fh-medium">
                    {ruleStatusWord(rule.status)}
                  </div>
                  <div>
                    <div className="fh-small fh-medium fh-text">{rule.label}</div>
                    <p data-rule-detail className="fh-small fh-soft">
                      {rule.detail}
                    </p>
                  </div>
                </div>
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export default function StatementDescriptorTool() {
  const [descriptor, setDescriptor] = useState("");
  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");
  const report = checkDescriptor({ descriptor, prefix, suffix });

  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader
        trail={[{ label: "Free tools", href: TOOLS_INDEX_PATH }, { label: PAGE.title }]}
        title={PAGE.title}
        subtext="Check a static descriptor, or a shortened prefix and a dynamic suffix, against Stripe's rules. The preview is the line Stripe builds. Nothing you type is sent to a server."
      />
      <div className="fh-mk-body fh-mk-body-wide">
        <div data-island="descriptor-checker" className="cap-stack" data-gap="8">
          <div className="fh-mk-grid-2">
            <form className="cap-stack" data-gap="5" onSubmit={(event) => event.preventDefault()}>
              <TextField
                name="descriptor"
                label="Statement descriptor"
                help="5 to 22 characters. Used on its own when you do not set a prefix and a suffix."
                value={descriptor}
                onChange={(event) => setDescriptor(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                maxLength={40}
                placeholder="ACME SOFTWARE"
              />
              <TextField
                name="prefix"
                label="Shortened prefix"
                help="Optional. 2 to 10 characters. Stripe adds an asterisk and a space after it on card charges."
                value={prefix}
                onChange={(event) => setPrefix(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                maxLength={20}
                placeholder="ACME"
              />
              <TextField
                name="suffix"
                label="Dynamic suffix"
                help="Optional. The product, plan, or invoice for this one charge."
                value={suffix}
                onChange={(event) => setSuffix(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                maxLength={30}
                placeholder="PRO PLAN"
              />
              <p className="fh-small fh-soft">
                Example from Stripe: prefix RUNCLUB and suffix OCT MARATHON become RUNCLUB* OCT
                MARATHON.
              </p>
            </form>

            <div className="cap-stack" data-gap="5">
              <div className="cap-panel">
                <div className="cap-panel-body">
                  <div>
                    <p className="fh-mono fh-tiny fh-quiet">Sample statement</p>
                    <p
                      id="statement-line"
                      data-statement-line
                      className="fh-statement-line fh-item-title fh-text"
                    >
                      {report.preview}
                    </p>
                    <p className="fh-small fh-quiet">Card •••• 4242 · Card purchase · $49.00</p>
                    <p data-statement-note className="fh-small fh-soft">
                      {report.previewNote}
                    </p>
                    <CopyButton
                      size="sm"
                      variant="secondary"
                      text={report.preview}
                      data-island="copy"
                      {...{ command: "--copy", commandfor: "statement-line" }}
                    >
                      Copy line
                    </CopyButton>
                  </div>
                </div>
              </div>
              <p data-rule-summary role="status" className="fh-small fh-medium fh-text">
                {report.summary}
              </p>
            </div>
          </div>

          <RuleGroups report={report} />

          <section>
            <h2 className="fh-mb-3 fh-subhead fh-medium fh-text">Make it recognizable</h2>
            <ul data-tips className="fh-contact-list fh-small fh-soft">
              {report.tips.map((tip) => (
                <li key={tip}>{tip}</li>
              ))}
            </ul>
          </section>

          <p className="fh-body fh-relaxed fh-soft">
            The longer guide is{" "}
            <Link to="/blog/stripe-billing-descriptor">how to set a Stripe billing descriptor</Link>
            . The rules checked here are{" "}
            <a href={STRIPE_RULES} rel="external">
              Stripe's statement descriptor requirements
            </a>
            . A descriptor customers do not recognize is a common start to an unrecognized dispute.{" "}
            <Link to="/product/disputes">Foxhound Disputes</Link> records those reasons when they
            arrive.
          </p>
        </div>
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
