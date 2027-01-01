import { relative } from "capsomer/behavior/time";
import { Table } from "capsomer/react/table";
import type { ReactNode } from "react";
import { routerRenderLink } from "capsomer/react/link";
import { Icon, iconChevronRight } from "capsomer/react/icons";
import { Row, RowList } from "capsomer/react/row-list";
import { Panel } from "capsomer/react/panel";
import { Status, type Tone as StatusTone } from "capsomer/react/status";
import "capsomer/panel.css";
import "capsomer/row-list.css";
import "capsomer/table.css";
import "capsomer/status.css";
// Capsomer's tokens, imported so the page is whole under any layout.
import "~/site-header.css";

import { getDb } from "~/db";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { RECOVERY_RATE_CAUTION_MAX, RECOVERY_RATE_RED_MAX } from "~/lib/dashboard/recovery-rate";
import {
  RECOVERY_SWITCH_LABEL,
  ONE_TIME_EMAILS_TOGGLE_LABEL,
  SUPPORT_EMAIL,
} from "~/lib/constants";
import { RECOVERY_SEQUENCE_DAYS } from "~/lib/marketing/decline-categories";
import { getVisibleCronStatus, type CronDisplayStatus } from "~/lib/help/platform-status.server";

import { LISTED } from "~/lib/integrations/listed";

import { ConsolePage } from "~/components/console-page";
import type { Route } from "./+types/help";
import { noindexMeta } from "~/lib/seo/noindex";

// /help, built from Capsomer's parts with no Foxhound CSS over them. Guides and contact are Panels so descriptions are never cut (row-list's detail line would). No second <main> inside the shell's.

export const meta = noindexMeta("Help - Foxhound");

/** Keep each checked against what Foxhound does: recovery retries a soft or network decline quietly before emailing (RECOVERY_SCHEDULES), there is no per-step body editor, and fraud schedules carry no retry. */
const QUICK_ANSWERS = [
  {
    q: "Why Hasn't My Payment Recovered Yet?",
    a: `Recovery sequences run over ${RECOVERY_SEQUENCE_DAYS} days. For a soft or network decline Foxhound retries the card quietly first, before your customer is emailed at all, so a payment that would have gone through on its own never turns into a dunning email. An expired card or a suspected fraud block cannot be retried that way, so those lead with the email and its card-update link. Check the payment detail page to see exactly when the next step is scheduled.`,
  },
  {
    q: "Which Failed Payments Does Foxhound Recover?",
    a: `Four kinds: subscriptions and invoices Stripe charges automatically, invoices your customers pay by hand, Checkout and Payment Link payments, and other one-time payments. Foxhound retries the card only for the first kind. For the others it emails the customer a link to finish paying, up to three times, and never retries. A payment with no customer email is shown as not recoverable by email and nothing is sent. The "${ONE_TIME_EMAILS_TOGGLE_LABEL}" switch in Settings, Email controls the one-time emails, and "${RECOVERY_SWITCH_LABEL}" still gates all sending.`,
  },
  {
    q: "How Do I Know If a Sequence Is Running?",
    a: "Go to Recovery, then Payments, and find the payment. If the status shows Active, the sequence is running. The payment detail page shows every step, scheduled, sent, and pending, with exact timestamps.",
  },
  {
    q: "What Does the Recovery Rate Percentage Mean?",
    a: `Recovery rate is the percentage of failed payments that were successfully recovered during the selected period. Up to ${RECOVERY_RATE_RED_MAX}% is low (shown in red), ${RECOVERY_RATE_RED_MAX + 1}-${RECOVERY_RATE_CAUTION_MAX}% is typical (amber), and above ${RECOVERY_RATE_CAUTION_MAX}% is strong (green). Early accounts with few data points will see more variance.`,
  },
  {
    q: "Why Did a Sequence Stop Before All Steps Ran?",
    a: "Sequences stop automatically when a payment recovers: the remaining steps cancel immediately. They also stop if you use Stop recovery on the payment, if the subscription is canceled, or if you cancel a one-time payment. A decline classified as fraud gets emails only: its sequence has no card retries.",
  },
  {
    q: "How Do I See What Email Was Sent to a Customer?",
    a: "Go to Recovery, then Payments, click the payment, and open any completed email step in the timeline. The full subject line and email body are shown. Open and click counts are tracked per step.",
  },
  {
    q: "Can I Change What the Recovery Emails Say?",
    a: "Yes. Go to Settings, then Brand voice, to change the tone for all emails or per decline category. Foxhound writes each email in that voice when the step sends.",
  },
];

// Audit first: the lowest-friction surface. Slugs are Foxhound's /docs routes.
const GUIDES = [
  { href: "/docs/platform", title: "Platform" },
  { href: "/docs/audit", title: "Audit" },
  { href: "/docs/recovery", title: "Recovery" },
  { href: "/docs/disputes", title: "Disputes" },
  { href: "/docs/intelligence", title: "Intelligence" },
  { href: "/docs/integrations", title: "Integrations and Webhooks" },
  ...(LISTED.slack ? [{ href: "/docs/slack", title: "Slack" }] : []),
  ...(LISTED.intercom ? [{ href: "/docs/intercom", title: "Intercom" }] : []),
];

/** One endpoint: workers/app.ts matches only `/mcp`. The note never names an AI vendor. */
const MCP_CONNECTOR = { name: "Foxhound Merchant", url: "foxhoundapp.com/mcp" };

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const nowMs = Date.now();
  // Cron status is platform-wide, so there is no account filter.
  const crons = await getVisibleCronStatus(getDb(env), nowMs);
  // Imported here so the MCP graph stays off every other page.
  const { MERCHANT_TOOL_NAMES, MERCHANT_WRITE_TOOL_NAMES } = await import("~/lib/mcp/tools.server");
  const writes = MERCHANT_WRITE_TOOL_NAMES.length;
  return {
    crons,
    nowMs,
    mcpNote: `${MERCHANT_TOOL_NAMES.length} tools, ${MERCHANT_TOOL_NAMES.length - writes} read and ${writes} write`,
  };
}

export default function Help({ loaderData }: Route.ComponentProps) {
  const { crons, nowMs, mcpNote } = loaderData;

  return (
    <ConsolePage title="Help" width="narrow">
      <section className="fh-mb-8">
        <h2 className={SECTION_LABEL}>Common Questions</h2>
        <div className="fh-help-faq">
          {QUICK_ANSWERS.map((item) => (
            <div key={item.q}>
              <h3 className="fh-mb-2 fh-body fh-medium fh-text">{item.q}</h3>
              <p className="fh-body fh-relaxed fh-soft">{item.a}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="fh-mb-8">
        <h2 className={SECTION_LABEL}>Guides</h2>
        <RowList label="Guides" gap="xs">
          {GUIDES.map((guide) => (
            <Row
              key={guide.href}
              variant="outline"
              title={guide.title}
              href={guide.href}
              renderLink={routerRenderLink}
              meta={<Icon d={iconChevronRight} className="fh-icon-16" />}
            />
          ))}
        </RowList>
      </section>

      {/* Each cron's name is its row header, so a screen reader hears it with its time and status. */}
      <section className="fh-mb-8">
        <h2 className={SECTION_LABEL}>Platform Status</h2>

        <div className="fh-mb-5">
          <StatusTable
            title="Background Jobs"
            headingId="help-background-jobs"
            columns={["Job", "Last succeeded", "Status"]}
          >
            {crons.map((cron) => (
              <tr key={cron.cronName}>
                <th scope="row">{cron.label}</th>
                <td data-label="Last succeeded">
                  {cron.lastSucceededAt
                    ? relative(cron.lastSucceededAt.getTime(), nowMs, "UTC")
                    : "never"}
                </td>
                <td data-label="Status">
                  <Status tone={CRON_TONE[cron.status].tone}>{CRON_TONE[cron.status].word}</Status>
                </td>
              </tr>
            ))}
          </StatusTable>
        </div>

        <StatusTable
          title="MCP Connectors"
          headingId="help-mcp-connectors"
          columns={["Connector", "Tools", "Status"]}
        >
          <tr>
            <th scope="row">
              {MCP_CONNECTOR.name}
              <span className="cap-table-aside">{MCP_CONNECTOR.url}</span>
            </th>
            <td data-label="Tools">{mcpNote}</td>
            <td data-label="Status">
              {/* Decorative: the row existing is the news. */}
              <span aria-hidden="true">
                <Status tone="ok">{null}</Status>
              </span>
            </td>
          </tr>
        </StatusTable>
      </section>

      <section>
        <h2 className={SECTION_LABEL}>Contact</h2>
        <Panel title="Support" level={3}>
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
        </Panel>
      </section>
    </ConsolePage>
  );
}

const SECTION_LABEL = "fh-mb-6 fh-tiny fh-medium fh-caps-wide fh-quiet";

/** Pending is for a cron that has never run. */
const CRON_TONE: Record<CronDisplayStatus, { tone: StatusTone; word: string }> = {
  ok: { tone: "ok", word: "OK" },
  stale: { tone: "warn", word: "Stale" },
  error: { tone: "crit", word: "Error" },
  pending: { tone: "nodata", word: "Pending" },
};

/** The column headers are sr-only so each cell still has its column's name read out (the app does not load Capsomer's base.css). */
function StatusTable({
  title,
  headingId,
  columns,
  children,
}: {
  title: string;
  headingId: string;
  columns: [string, string, string];
  children: ReactNode;
}) {
  return (
    <Panel title={title} level={3} headingId={headingId} flush>
      <Table caption={title} captionHidden labelledBy={headingId} reflow>
        <thead className="cap-sr-only">
          <tr>
            {columns.map((name) => (
              <th key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </Table>
    </Panel>
  );
}
