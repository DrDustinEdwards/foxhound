import { useState } from "react";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { CopyButton } from "capsomer/react/copy";
import { Field, TextField } from "capsomer/react/field";
import { ButtonLink, Link } from "capsomer/react/link";
import { NativeSelect } from "capsomer/react/select-native";

import { CTA_BUTTON } from "~/components/marketing-card";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { requireTool, TOOLS_INDEX_PATH } from "~/lib/marketing/tools/catalog";
import { buildRebuttal, REBUTTAL_REASONS } from "~/lib/marketing/tools/rebuttal";
import { organizationJsonLd, webApplicationJsonLd } from "~/lib/seo/jsonld";
import { pageMeta } from "~/lib/seo/meta";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";

import "capsomer/button.css";
import "capsomer/copy.css";
import "capsomer/field.css";
import "capsomer/panel.css";
import "capsomer/select.css";
import "~/site-header.css";
import "~/tools.css";

import type { Route } from "./+types/rebuttal";

const PAGE = requireTool("/tools/rebuttal-letter");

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

export default function RebuttalLetterTool() {
  const [reason, setReason] = useState(REBUTTAL_REASONS[0].id);
  const [business, setBusiness] = useState("");
  const [customer, setCustomer] = useState("");
  const [amount, setAmount] = useState("");
  const [chargeDate, setChargeDate] = useState("");
  const [product, setProduct] = useState("");
  const [facts, setFacts] = useState("");
  const letter = buildRebuttal({ reason, business, customer, amount, chargeDate, product, facts });

  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader
        trail={[{ label: "Free tools", href: TOOLS_INDEX_PATH }, { label: PAGE.title }]}
        title={PAGE.title}
        subtext="Pick the Stripe dispute reason, fill in a few fields, and copy a letter plus the evidence fields to complete in the Dashboard. This is a template. It does not read your Stripe account and it does not call a model."
      />
      <div className="fh-mk-body fh-mk-body-wide">
        <div data-island="rebuttal-letter" className="cap-stack" data-gap="8">
          <div className="fh-mk-grid-2">
            <form className="cap-stack" data-gap="5" onSubmit={(event) => event.preventDefault()}>
              <Field label="Dispute reason" id="dispute-reason">
                {(props) => (
                  <NativeSelect
                    {...props}
                    name="reason"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    options={REBUTTAL_REASONS.map((item) => ({
                      value: item.id,
                      label: item.label,
                    }))}
                  />
                )}
              </Field>
              <TextField
                name="business"
                label="Business name"
                value={business}
                onChange={(event) => setBusiness(event.target.value)}
                autoComplete="organization"
                placeholder="Acme"
              />
              <TextField
                name="customer"
                label="Customer name"
                value={customer}
                onChange={(event) => setCustomer(event.target.value)}
                autoComplete="off"
                placeholder="Jordan Lee"
              />
              <TextField
                name="amount"
                label="Amount"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                autoComplete="off"
                placeholder="$49.00"
              />
              <TextField
                name="chargeDate"
                label="Charge date"
                value={chargeDate}
                onChange={(event) => setChargeDate(event.target.value)}
                autoComplete="off"
                placeholder="March 3, 2026"
              />
              <TextField
                name="product"
                label="Product or plan"
                value={product}
                onChange={(event) => setProduct(event.target.value)}
                autoComplete="off"
                placeholder="Pro plan"
              />
              <Field
                label="Facts to include"
                id="rebuttal-facts"
                help="Optional. Only what you can point to."
              >
                {(props) => (
                  <textarea
                    {...props}
                    className="cap-input"
                    name="facts"
                    rows={4}
                    value={facts}
                    onChange={(event) => setFacts(event.target.value)}
                    maxLength={600}
                  />
                )}
              </Field>
              <p data-facts-help className="fh-small fh-soft">
                {letter.factsHelp}
              </p>
            </form>

            <div className="cap-stack" data-gap="5">
              <p data-reason-about className="fh-body fh-relaxed fh-soft">
                {letter.about}
              </p>
              <div className="cap-panel">
                <div className="cap-panel-body">
                  <div className="cap-stack" data-gap="4">
                    <div className="cap-cluster" data-gap="3" data-align="center">
                      <h2 className="fh-subhead fh-medium fh-text">Letter</h2>
                      <CopyButton
                        size="sm"
                        variant="secondary"
                        text={letter.letter}
                        data-island="copy"
                        {...{ command: "--copy", commandfor: "rebuttal-letter" }}
                      >
                        Copy letter
                      </CopyButton>
                    </div>
                    <pre
                      id="rebuttal-letter"
                      data-letter
                      className="fh-tool-pre fh-small fh-relaxed fh-text"
                    >
                      {letter.letter}
                    </pre>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <section>
            <h2 className="fh-mb-2 fh-subhead fh-medium fh-text">Stripe evidence fields</h2>
            <p className="fh-mb-4 fh-small fh-soft">
              Fill these in the dispute in the Stripe Dashboard. Text is typed. File is an upload.
              Paste the letter into uncategorized_text, or shorten it. Do not invent a document you
              do not have.
            </p>
            <ul data-evidence-list className="fh-tool-evidence">
              {letter.evidence.map((item) => (
                <li key={item.field}>
                  <div className="fh-mono fh-small">{item.field}</div>
                  <div className="fh-small fh-medium fh-text">
                    {item.label} · {item.kind === "file" ? "File" : "Text"}
                  </div>
                  <p className="fh-small fh-soft">{item.hint}</p>
                </li>
              ))}
            </ul>
          </section>

          <div className="cap-panel">
            <div className="cap-panel-body">
              <div className="cap-stack" data-gap="4">
                <h2 className="fh-subhead fh-medium fh-text">
                  Foxhound writes this from the dispute
                </h2>
                <p className="fh-body fh-relaxed fh-soft">
                  This page is a blank you fill in. It is not legal advice, and it is not filed
                  anywhere. Foxhound's Disputes product drafts the evidence from the charge, the
                  subscription, and the emails the customer was actually sent. You review it before
                  anything is submitted.
                </p>
                <div>
                  <ButtonLink
                    to="/product/disputes"
                    className={CTA_BUTTON}
                    variant="primary"
                    size="lg"
                  >
                    See Disputes
                  </ButtonLink>
                </div>
                <p className="fh-small fh-soft">
                  More on the shape of a response:{" "}
                  <Link to="/blog/chargeback-rebuttal-letter">
                    how to write a chargeback rebuttal letter
                  </Link>
                  .
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
