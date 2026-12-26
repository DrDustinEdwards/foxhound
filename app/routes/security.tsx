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
} from "~/lib/constants";
import { STRIPE_AUDIT_SCOPE } from "~/lib/stripe/constants";
import { AUDIT_GRANT_MINUTES } from "~/lib/marketing/audit-access";
import { STRIPE_WRITE_LIST, STRIPE_WRITES_LIMITS, SUBPROCESSORS } from "~/lib/marketing/trust-copy";
import { GOVERNING_LAW_JURISDICTION, LEGAL_NAME, SUPPORT_EMAIL } from "~/lib/seo/jsonld";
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
      "How Foxhound handles Stripe access, encryption, data retention, subprocessors and vulnerability reports.",
    path: "/security",
  });
}

/** A list item from a sentence fragment: first letter up, full stop on. */
const sentence = (text: string) => `${text[0]?.toUpperCase()}${text.slice(1)}.`;

const SECTIONS: LegalSection[] = [
  {
    id: "stripe-access",
    title: "What Foxhound can do in your Stripe account",
    body: (
      <>
        <p>
          Merchant accounts connect by installing the Foxhound Stripe App. The free audit uses a
          short Stripe grant of its own. Each asks for the access described here.
        </p>
        <p>
          <strong className="fh-text">
            The free audit requests {STRIPE_AUDIT_SCOPE} scope too.
          </strong>{" "}
          Stripe no longer offers read-only access to platforms like Foxhound, so Stripe asks you
          for full (read and write) access. During the audit Foxhound only reads invoices,
          subscriptions, disputes and customer records to produce the report, and writes nothing.
          After {AUDIT_GRANT_MINUTES} minutes Foxhound disconnects itself from your Stripe account,
          unless you connect a Foxhound account.
        </p>
        <p>
          <strong className="fh-text">Merchant onboarding installs the Foxhound Stripe App.</strong>{" "}
          The app asks for write permissions because recovery involves writes. Foxhound writes for
          these things and no others.
        </p>
        <ul>
          {STRIPE_WRITE_LIST.map((write) => (
            <li key={write}>{sentence(write)}</li>
          ))}
        </ul>
        <p>Foxhound {STRIPE_WRITES_LIMITS}.</p>
        <p>
          An audit prospect who becomes a merchant installs the Stripe App at that point. The audit
          connection is never silently upgraded.
        </p>
      </>
    ),
  },
  {
    id: "card-data",
    title: "Card data",
    body: (
      <p>
        The full card number and CVC are entered on Stripe and never reach Foxhound. For a card
        Foxhound watches, it keeps the brand, last four digits and expiry month and year. When a
        customer updates a card through a Foxhound link, the page collects nothing: it hands off to
        Stripe and Foxhound learns only that the payment method changed.
      </p>
    ),
  },
  {
    id: "encryption",
    title: "Encryption at rest",
    body: (
      <>
        <p>
          The Stripe access token for a connected account is encrypted before it is stored, using
          AES-256-GCM with a 96-bit initialization vector per record. A Slack webhook URL, if you
          add one for alerts, is sealed with the same keyring. Nothing else Foxhound stores is a
          credential.
        </p>
        <p>
          Keys are a keyring rather than a single value: every stored record carries the id of the
          key that encrypted it, so a key can be rotated by adding a new one and re-encrypting on
          read, without a migration that has to touch every row at once. Traffic in transit is TLS
          end to end, terminated by Cloudflare. Cloudflare shields the site from DDoS attacks.
        </p>
      </>
    ),
  },
  {
    id: "sessions",
    title: "Accounts and sessions",
    body: (
      <>
        <p>
          Sign-in has no passwords: a link or code sent to your email, a passkey, or your Google or
          Apple account. Sessions are stored in Cloudflare D1, the same database as the rest of the
          application data. Sessions are not held in a key-value store or in a third-party session
          service.
        </p>
        <p>
          API keys for the Foxhound MCP endpoint are shown once, at the moment you generate them,
          and only a hash is stored, so Foxhound cannot show you a key again and cannot leak one it
          does not hold. Revoking a key takes effect immediately. Some actions are never available
          to an API key at all: submitting dispute evidence, connecting or disconnecting Stripe, and
          anything that records an outcome or bills. Those require a signed-in person, and the
          endpoint exposes no tool for them.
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
          Foxhound shares data with these providers. The same list is in the{" "}
          <Link to="/privacy">privacy policy</Link>.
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
    title: "How long data is kept",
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
          account removes it. Neither waives fees already earned on recoveries Foxhound attributed.
        </p>
      </>
    ),
  },
  {
    id: "disclosure",
    title: "Reporting a vulnerability",
    body: (
      <>
        <p>
          Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> with what you found and how
          to reproduce it. The same address is published at{" "}
          <a href="/.well-known/security.txt">/.well-known/security.txt</a> per RFC 9116, with an
          expiry date so you can tell the contact is current.
        </p>
        <p>
          Foxhound is a small operation and runs no bug bounty, so there is no payment and no triage
          queue. What there is: a real address that a person reads, and no legal action against
          anyone who reports a genuine issue in good faith and gives us a chance to fix it before
          publishing.
        </p>
      </>
    ),
  },
  {
    id: "entity",
    title: "Who operates Foxhound",
    body: (
      <>
        <p>
          Foxhound is operated by {LEGAL_NAME}, a {GOVERNING_LAW_JURISDICTION} limited liability
          company.
        </p>
        <p>
          Foxhound holds no third-party security certification. Nothing here is an audit,
          attestation or compliance claim, and none will appear on this page until an assessor has
          signed one.
        </p>
      </>
    ),
  },
];

export default function SecurityPage() {
  return (
    <LegalBody>
      <LegalDoc
        title="Security"
        updated="2026-11-11"
        intro={
          <>
            <p>
              This page covers what Foxhound can reach in a connected Stripe account and how that
              access is stored. It lists who else processes the data. It says how to report a
              vulnerability. This page describes how the system works today.
            </p>
            <dl className="fh-facts">
              <div>
                <dt>Stripe access token</dt>
                <dd>AES-256-GCM</dd>
              </div>
              <div>
                <dt>Card number and CVC</dt>
                <dd>Stay on Stripe</dd>
              </div>
              <div>
                <dt>Free audit access</dt>
                <dd>Ends after {AUDIT_GRANT_MINUTES} minutes</dd>
              </div>
              <div>
                <dt>Dispute files</dt>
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
