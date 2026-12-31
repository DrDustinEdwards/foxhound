// Its link is a digest token: it switches off this account's digest and suppresses no address.

import { formatDate } from "capsomer/behavior/time";
import { plural } from "@drdustinedwards/site-helpers/text";
import type { Block } from "capsomer/email";

import { recoveryFooterNote } from "~/lib/email/templates";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { formatAmounts, type CurrencyAmount } from "~/lib/money/totals";
import { percent } from "capsomer/behavior/meter";

export const DIGEST_TEMPLATE = "weekly_digest";

export interface DigestNumbers {
  totalFailed: number;
  /** Recovered in the week, whenever they failed. */
  totalRecovered: number;
  /** How many of totalFailed are recovered, which the rate is on. */
  recoveredOfFailed: number;
  /** Per currency. */
  recoveredRevenue: CurrencyAmount[];
  /** What is still unpaid of totalFailed, and still being recovered. */
  atRiskRevenue: CurrencyAmount[];
  activeCount: number;
  emailsSent: number;
  winBackCount: number;
  expiringCardCount: number;
  openDisputeCount: number;
  openDisputeAmounts: CurrencyAmount[];
  /** An empty total reads as zero in it; a high-risk customer's MRR is in it. */
  currency: string;
}

export interface DigestInput extends DigestNumbers {
  senderName: string | null;
  disputesActive: boolean;
  highRiskCustomers: { name: string; mrrCents: number | null; currency: string | null }[];
  /** Flagged by the nightly scoring. */
  personalOutreachCount: number;
  /** So the header line and subject agree. */
  now: Date;
  baseUrl: string;
}

const DIGEST_SENDER_FALLBACK = "Foxhound";

const DIGEST_FROM_NAME = "Foxhound";

function digestSubject(now: Date): string {
  return `Your weekly platform report: ${formatDate(now, { year: false })}`;
}

function row(label: string, value: string): Block {
  return { type: "paragraph", text: `${label}: ${value}` };
}

function disputesSection(input: DigestInput): Block[] {
  if (!input.disputesActive || input.openDisputeCount === 0) return [];
  const noun = input.openDisputeCount === 1 ? "dispute" : "disputes";
  const amount = formatAmounts(input.openDisputeAmounts, { currency: input.currency });
  return [
    { type: "paragraph", text: "Disputes" },
    {
      type: "paragraph",
      text:
        `${input.openDisputeCount} open ${noun} totaling ${amount} ${input.openDisputeCount === 1 ? "needs" : "need"} a response. ` +
        "Foxhound has staged evidence for each.",
    },
    { type: "button", label: "View disputes \u2192", url: `${input.baseUrl}/disputes/dashboard` },
  ];
}

function intelligenceSection(input: DigestInput): Block[] {
  const outreach = input.personalOutreachCount;
  if (input.highRiskCustomers.length === 0 && outreach === 0) return [];
  const out: Block[] = [{ type: "paragraph", text: "Intelligence" }];
  if (outreach > 0) {
    out.push({
      type: "paragraph",
      text: `${plural(outreach, "customer")} flagged for personal outreach.`,
    });
  }
  if (input.highRiskCustomers.length > 0) {
    out.push(
      { type: "paragraph", text: "Top at-risk customers" },
      ...input.highRiskCustomers.map((c): Block =>
        c.mrrCents != null
          ? row(c.name, `${formatMoney(c.mrrCents, c.currency ?? input.currency)}/mo`)
          : { type: "paragraph", text: c.name },
      ),
    );
  }
  out.push({
    type: "button",
    label: "View recommendations \u2192",
    url: `${input.baseUrl}/intelligence/recommendations`,
  });
  return out;
}

function buildDigestBlocks(input: DigestInput): Block[] {
  const rate = percent(input.recoveredOfFailed, input.totalFailed);
  const weekEnding = formatDate(input.now, { style: "weekday" });

  return [
    { type: "fine", text: `Week ending ${weekEnding}` },
    { type: "heading", text: "Your recovery summary" },
    row("Revenue recovered", formatAmounts(input.recoveredRevenue, { currency: input.currency })),
    row("Recovery rate", `${rate}% of the failed payments detected this week`),
    row("Failed payments detected", String(input.totalFailed)),
    row("Payments recovered", String(input.totalRecovered)),
    row("Revenue at risk", formatAmounts(input.atRiskRevenue, { currency: input.currency })),
    row("Active recovery sequences", String(input.activeCount)),
    row("Recovery emails sent", String(input.emailsSent)),
    row("Active win-back sequences", String(input.winBackCount)),
    ...(input.expiringCardCount > 0
      ? [row("Cards expiring soon", String(input.expiringCardCount))]
      : []),
    ...(input.disputesActive && input.openDisputeCount > 0
      ? [
          row(
            "Open disputes",
            `${input.openDisputeCount}, ${formatAmounts(input.openDisputeAmounts, { currency: input.currency })}`,
          ),
        ]
      : []),
    ...disputesSection(input),
    ...intelligenceSection(input),
    { type: "button", label: "View Dashboard", url: `${input.baseUrl}/recovery/dashboard` },
  ];
}

export function digestContent(input: DigestInput): {
  fromName: string;
  subject: string;
  blocks: Block[];
  footerNote: string;
} {
  return {
    fromName: DIGEST_FROM_NAME,
    subject: digestSubject(input.now),
    blocks: buildDigestBlocks(input),
    footerNote: recoveryFooterNote(
      input.senderName?.trim() || DIGEST_SENDER_FALLBACK,
      input.now.getUTCFullYear(),
    ),
  };
}
