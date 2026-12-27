import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { LegalBody } from "~/components/legal-page";
import { Link } from "capsomer/react/link";
import { LegalDoc, type LegalSection } from "capsomer/react/legal-doc";
import "capsomer/legal-doc.css";
import "capsomer/link.css";
import {
  RETENTION_AI_CALLS_DAYS,
  RETENTION_DISPUTE_FILES_DAYS,
  RETENTION_EMAIL_SENDS_DAYS,
  RETENTION_ENGAGEMENT_DAYS,
  RETENTION_WEBHOOK_EVENTS_DAYS,
  SUPPORT_EMAIL,
} from "~/lib/constants";
import { STRIPE_AUDIT_SCOPE } from "~/lib/stripe/constants";
import { AUDIT_GRANT_MINUTES } from "~/lib/marketing/audit-access";
import { STRIPE_WRITE_LIST, STRIPE_WRITES_LIMITS, SUBPROCESSORS } from "~/lib/marketing/trust-copy";
import { GOVERNING_LAW_JURISDICTION, LEGAL_NAME } from "~/lib/seo/jsonld";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { pageMeta } from "~/lib/seo/meta";

import type { Route } from "./+types/security";

// /security states what Foxhound actually does and nothing else: no attestation claim of any kind appears until an auditor has signed one, so there is no SOC 2, no penetration test, no "bank-grade", no compliance badge and no security theater. A buyer's security questionnaire is answered by facts about the system or it is not answered.
// EVERY FACTUAL CLAIM IS DERIVED FROM THE THING THAT MAKES IT TRUE: the OAuth scopes come from the constants the OAuth calls send, and the retention windows from the constants the sweepers delete on, so this page cannot drift away from the code. The subprocessor list is pinned to /privacy's, because two pages naming different subprocessors is a worse failure than either naming none. The shell is /privacy's and /terms': Capsomer's LegalDoc in legal-page's column.

export const loader = siteUrlLoader;

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Security",
    description:
      "How Foxhound handles Stripe access, encryption, data retention, subprocessors, and vulnerability reports.",
    path: "/security",
  });
}

/** A list item from a sentence fragment: first letter up, full stop on. */
const sentence = (text: string) => `${text[0]?.toUpperCase()}${text.slice(1)}.`;

const SECTIONS: LegalSection[] = [
  {
    id: "stripe-access",
    title: "What Foxhound Can Do in Your Stripe Account",
    body: (
      <>
        <p>
          The free audit and the Foxhound Stripe App each ask Stripe for {STRIPE_AUDIT_SCOPE}{" "}
          access. Stripe offers platforms no read-only access.
        </p>
        <p>
          The free audit only reads. It disconnects itself after {AUDIT_GRANT_MINUTES} minutes
          unless you connect a Foxhound account.
        </p>
        <p>The Stripe App writes for these things and no others.</p>
        <ul>
          {STRIPE_WRITE_LIST.map((write) => (
            <li key={write}>{sentence(write)}</li>
          ))}
        </ul>
        <p>Foxhound {STRIPE_WRITES_LIMITS}.</p>
        <p>An audit connection never becomes a merchant connection.</p>
      </>
    ),
  },
  {
    id: "card-data",
    title: "Card Data",
    body: (
      <p>
        The full card number and CVC are entered on Stripe and never reach Foxhound. Foxhound keeps
        the brand, last four digits, and expiry date. A customer who updates a card does it on
        Stripe.
      </p>
    ),
  },
  {
    id: "encryption",
    title: "Encryption at Rest",
    body: (
      <>
        <p>
          The Stripe access token is encrypted with AES-256-GCM before it is stored. A Slack webhook
          URL is encrypted the same way. Keys can be rotated.
        </p>
        <p>Traffic is encrypted with TLS. Cloudflare shields the site from DDoS attacks.</p>
      </>
    ),
  },
  {
    id: "sessions",
    title: "Accounts and Sessions",
    body: (
      <>
        <p>
          Sign-in has no passwords. You sign in with an emailed link or code, a passkey, or your
          Google account.
        </p>
        <p>
          An API key is shown once and Foxhound stores only a hash of it. Revoking a key takes
          effect immediately. An API key cannot submit dispute evidence, connect or disconnect
          Stripe, or bill.
        </p>
      </>
    ),
  },
  {
    id: "subprocessors",
    title: "Subprocessors",
    body: (
      <>
        <p>
          The same list is in the <Link to="/privacy">privacy policy</Link>.
        </p>
        <table className="fh-plain-table">
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col">What it does</th>
            </tr>
          </thead>
          <tbody>
            {SUBPROCESSORS.map(({ role, name }) => (
              <tr key={name}>
                <th scope="row">{name}</th>
                <td>{role}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Foxhound does not sell data and does not share it with advertising or analytics networks.
        </p>
      </>
    ),
  },
  {
    id: "retention",
    title: "How Long Data Is Kept",
    body: (
      <>
        <p>
          Scheduled jobs delete data once it is older than these windows. Billing records are kept
          for as long as the law requires.
        </p>
        <table className="fh-plain-table">
          <thead>
            <tr>
              <th scope="col">Data</th>
              <th scope="col">Kept for</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Engagement events</th>
              <td>{RETENTION_ENGAGEMENT_DAYS} days</td>
            </tr>
            <tr>
              <th scope="row">Email send records</th>
              <td>{RETENTION_EMAIL_SENDS_DAYS} days</td>
            </tr>
            <tr>
              <th scope="row">Webhook events</th>
              <td>{RETENTION_WEBHOOK_EVENTS_DAYS} days</td>
            </tr>
            <tr>
              <th scope="row">AI call logs</th>
              <td>{RETENTION_AI_CALLS_DAYS} days</td>
            </tr>
            <tr>
              <th scope="row">Dispute evidence files</th>
              <td>{RETENTION_DISPUTE_FILES_DAYS} days after the dispute closes</td>
            </tr>
          </tbody>
        </table>
        <p>
          Disconnecting Stripe stops recovery work on that account immediately. Canceling the
          account removes it. Neither waives fees Foxhound already earned.
        </p>
      </>
    ),
  },
  {
    id: "disclosure",
    title: "Reporting a Vulnerability",
    body: (
      <>
        <p>
          Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> with what you found and how
          to reproduce it. The address is also at{" "}
          <a href="/.well-known/security.txt">/.well-known/security.txt</a>.
        </p>
        <p>
          There is no bug bounty. Foxhound takes no legal action against anyone who reports an issue
          in good faith and gives us time to fix it.
        </p>
      </>
    ),
  },
  {
    id: "entity",
    title: "Who Operates Foxhound",
    body: (
      <>
        <p>
          Foxhound is operated by {LEGAL_NAME}, a {GOVERNING_LAW_JURISDICTION} limited liability
          company.
        </p>
        <p>Foxhound holds no third-party security certification.</p>
      </>
    ),
  },
];

export default function SecurityPage() {
  return (
    <LegalBody>
      <LegalDoc
        title="Security"
        updated="2026-12-27"
        intro={
          <>
            <dl className="fh-facts">
              <div>
                <dt>Stripe Access Token</dt>
                <dd>AES-256-GCM</dd>
              </div>
              <div>
                <dt>Card Number and CVC</dt>
                <dd>Stay on Stripe</dd>
              </div>
              <div>
                <dt>Free Audit Access</dt>
                <dd>
                  Ends after {AUDIT_GRANT_MINUTES} minutes, unless you connect a Foxhound account
                </dd>
              </div>
              <div>
                <dt>Dispute Files</dt>
                <dd>Deleted after {RETENTION_DISPUTE_FILES_DAYS} days</dd>
              </div>
            </dl>
          </>
        }
        sections={SECTIONS}
      />
    </LegalBody>
  );
}

export const headers = () => publicPageHeaders();
