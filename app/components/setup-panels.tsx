import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { TextField } from "capsomer/react/field";
import { Link } from "capsomer/react/link";
import { Panel } from "capsomer/react/panel";
import { StaticStatTile, StatTiles } from "capsomer/react/stat-tile";
import { formatDate, until } from "capsomer/behavior/time";
import { markup } from "capsomer/behavior/trusted-html";
import { useState } from "react";
import { Form } from "react-router";
import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/field.css";
import "capsomer/link.css";
import "capsomer/panel.css";
import "capsomer/stat-tile.css";

import { Lines } from "~/components/audit/section-parts";
import { failedPaymentTotals, formatTotals, SCOPE_UNREAD } from "~/lib/audit/render";
import { MINUTE_MS, RECOVERY_MAX_AGE_DAYS } from "~/lib/constants";
import { formatAmounts } from "~/lib/money/totals";
import { buildTemplateEmail, type TemplateEmailInput } from "~/lib/recovery/email-template";
import { REPLY_TO_EMAIL_MAX_LENGTH } from "~/lib/settings/reply-to";
import { SENDER_NAME_MAX_LENGTH } from "~/lib/settings/sender-name";
import type { StartCheck } from "~/lib/settings/start-check.server";
import type { StartField } from "~/lib/settings/start-form.server";
import type { loader } from "~/routes/app/setup";

// The panels of /setup (routes/app/setup.tsx).

export type SetupData = Awaited<ReturnType<typeof loader>>;

/** Stripe's own switch for the emails that would double Foxhound's (docs.stripe.com/billing/revenue-recovery/customer-emails). */
const STRIPE_EMAILS_URL = "https://dashboard.stripe.com/revenue_recovery/emails";

/** Stripe's evidence deadlines are UTC days. */
const dayOf = (at: Date) => formatDate(at, { style: "monthDay", zone: "UTC" }) ?? "";

export function WhatWeFound({
  audit,
  evidenceDue,
  historyRead,
  failed,
  reading,
  readNext,
}: Pick<SetupData, "audit" | "evidenceDue" | "historyRead"> & {
  failed: string | null;
  reading: boolean;
  readNext: () => void;
}) {
  const unread = { tone: "nodata", reason: SCOPE_UNREAD } as const;
  const failures = audit && [audit.failedInvoices, audit.failedOneTimePayments];
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return (
    <Panel title="What We Found">
      {failed ? (
        <Alert
          tone="crit"
          action={
            <Button size="sm" pending={reading} onClick={readNext}>
              Try again
            </Button>
          }
        >
          {failed}
        </Alert>
      ) : null}
      {audit && failures ? (
        <>
          <StatTiles layout="grid" label={`Your last ${audit.lookbackDays} days in Stripe`}>
            <StaticStatTile
              label="Failed payments"
              {...(failures.every((f) => f !== null)
                ? {
                    figure: (
                      <Lines lines={formatTotals(failedPaymentTotals(audit), audit.currency)} />
                    ),
                    detail: count(
                      failures.reduce((n, f) => n + f.count, 0),
                      "payment",
                      "payments",
                    ),
                  }
                : unread)}
            />
            <StaticStatTile
              label="Open disputes"
              {...(audit.disputes
                ? {
                    figure: (
                      <Lines lines={formatTotals(audit.disputes.open.totals, audit.currency)} />
                    ),
                    detail: evidenceDue
                      ? `Next evidence due ${dayOf(evidenceDue)}`
                      : count(audit.disputes.open.count, "dispute", "disputes"),
                  }
                : unread)}
            />
            <StaticStatTile
              label="Expiring cards"
              {...(audit.expiringCards
                ? { figure: audit.expiringCards.count, detail: "By the end of next month" }
                : unread)}
            />
          </StatTiles>
          <p className="fh-mt-4 fh-small fh-quiet">
            From your last {audit.lookbackDays} days in Stripe. Foxhound does not start on payments
            that failed more than {RECOVERY_MAX_AGE_DAYS} days ago.{" "}
            <Link to={`/audit/results/${audit.id}`}>See the full audit</Link>
          </p>
        </>
      ) : failed ? null : (
        <>
          <p role="status" className="fh-small fh-soft">
            {historyRead
              ? "Adding up what failed in your Stripe account."
              : "Reading your failed payments and disputes from Stripe. A large account takes a few minutes."}
          </p>
          <noscript>
            <Form method="post" className="fh-mt-4">
              <Button type="submit" name="intent" value="read">
                Read the next part
              </Button>
            </Form>
          </noscript>
        </>
      )}
    </Panel>
  );
}

/** Shown until there is a payment of the merchant's own to write about. */
const sampleEmail = (merchantName: string): TemplateEmailInput => ({
  merchantName,
  declineCategory: "soft",
  amountFormatted: "$49.00",
  updateUrl: "#",
  stepType: "email_day1",
});

/** One email as the customer reads it, signed with the name in the box as it is typed. */
function EmailPreview({
  input,
  heading,
  sender,
}: {
  input: TemplateEmailInput;
  heading: string;
  sender: string;
}) {
  const { subject, bodyHtml } = buildTemplateEmail({
    ...input,
    merchantName: sender,
    senderName: sender,
  });
  return (
    <figure>
      <figcaption className="fh-small fh-medium fh-text">{heading}</figcaption>
      <div className="fh-box fh-payment-preview fh-small fh-text">
        <p className="fh-tiny fh-quiet">From: {sender}</p>
        <p className="fh-medium">{subject}</p>
        {/* The template escapes every value. Its links lead nowhere here, so the copy is inert. */}
        <div
          inert
          className="cap-stack fh-mt-3"
          data-gap="4"
          dangerouslySetInnerHTML={markup(bodyHtml)}
        />
      </div>
    </figure>
  );
}

export function WhatCustomersSee({
  saved,
  emails,
  error,
}: {
  saved: SetupData;
  emails: TemplateEmailInput[] | null;
  error: (field: StartField) => string | undefined;
}) {
  const [senderName, setSenderName] = useState(saved.senderName);
  const sender = senderName.trim() || saved.accountName;
  const own = emails && emails.length > 0;
  return (
    <Panel title="What Customers Will See">
      <p className="fh-mb-5-5 fh-small fh-soft">
        Nothing is sent from this page. Foxhound words each email for the payment it is about.
      </p>
      <div className="cap-stack" data-gap="6">
        <div className="fh-recpanel-pair">
          <TextField
            announce
            name="senderName"
            type="text"
            label="Sender name"
            help="Who your customers see each email is from."
            value={senderName}
            onChange={(e) => setSenderName(e.currentTarget.value)}
            placeholder={saved.accountName}
            maxLength={SENDER_NAME_MAX_LENGTH}
            error={error("senderName")}
          />
          <TextField
            announce
            name="replyToEmail"
            type="email"
            label="Reply-to email"
            help="Where customers' replies go. Without one, replies do not reach you."
            defaultValue={saved.replyToEmail}
            maxLength={REPLY_TO_EMAIL_MAX_LENGTH}
            error={error("replyToEmail")}
          />
        </div>
        <div className="fh-recpanel-pair">
          {own ? (
            emails.map((input) => (
              <EmailPreview
                key={input.unpaidSince ? "older" : "recent"}
                input={input}
                heading={
                  input.unpaidSince ? "For an older failure" : "For one of your failed payments"
                }
                sender={sender}
              />
            ))
          ) : (
            <EmailPreview input={sampleEmail(sender)} heading="A sample" sender={sender} />
          )}
        </div>
      </div>
      <p className="fh-mt-5 fh-small fh-soft">
        Stripe can email customers about failed payments too. Turn off{" "}
        <a href={STRIPE_EMAILS_URL} target="_blank" rel="noreferrer">
          Send emails when card payments fail
        </a>{" "}
        in Stripe so they are not written to twice.
      </p>
    </Panel>
  );
}

/** A moment in the merchant's own time zone. Only drawn once the page has read Stripe, so in their browser. */
const localTime = (at: Date) =>
  formatDate(at, {
    style: "medium",
    time: true,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    zoneName: true,
  });

export const payments = (n: number) => `${n} ${n === 1 ? "payment" : "payments"}`;

/** The first email and first card retry, soonest first. The engine runs every five minutes, so one already due is
 *  minutes away. */
export function FirstRuns({
  emailAt,
  retryAt,
  from,
  label,
}: {
  emailAt: Date | null;
  retryAt: Date | null;
  from: Date;
  label: "First" | "Next";
}) {
  const runs = [
    { what: "email", at: emailAt },
    { what: "card retry", at: retryAt },
  ]
    .flatMap(({ what, at }) => (at ? [{ what, ms: at.getTime() }] : []))
    .sort((a, b) => a.ms - b.ms);
  return runs.map(({ what, ms }) => (
    <li key={what}>
      {label} {what}{" "}
      {ms - from.getTime() < MINUTE_MS ? "within minutes" : until(ms, from.getTime())}
    </li>
  ));
}

export function WhatWillStart({ check }: { check: StartCheck }) {
  const { starting, left } = check;
  return (
    <>
      {starting.count === 0 ? (
        <p className="fh-body fh-text">
          Nothing to start right now. Foxhound starts on the next payment that fails.
        </p>
      ) : (
        <>
          <p className="fh-title fh-medium fh-text">
            {payments(starting.count)}, {formatAmounts(starting.totals)}
          </p>
          <p className="fh-mt-4 fh-small fh-medium fh-text">Once you start</p>
          <ul className="fh-mt-2 fh-small fh-soft">
            <FirstRuns
              label="First"
              emailAt={check.firstEmailAt}
              retryAt={check.firstRetryAt}
              from={check.checkedAt}
            />
            {starting.emailOnly > 0 ? (
              <li>
                {payments(starting.emailOnly)} by email only, because only the customer can fix it
              </li>
            ) : null}
          </ul>
        </>
      )}
      {left.length > 0 ? (
        <>
          <p className="fh-mt-5 fh-small fh-medium fh-text">Left out</p>
          <ul className="fh-mt-2 fh-small fh-soft">
            {left.map((g) => (
              <li key={g.reason}>
                {payments(g.count)}, {formatAmounts(g.totals)}: {g.reason}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className="fh-mt-4 fh-tiny fh-quiet">Checked in Stripe {localTime(check.checkedAt)}.</p>
    </>
  );
}

/** What else the switch starts, and the dispute work it leaves alone. */
export function WhatElse({ saved }: { saved: SetupData }) {
  const also = [
    ...(saved.expiringCardEmails ? ["customers whose card is about to expire"] : []),
    ...(saved.winbackEmails ? ["customers who cancel, with an offer to restart"] : []),
  ];
  return (
    <div className="fh-mt-5 cap-stack fh-small fh-soft" data-gap="5">
      {also.length > 0 ? (
        <p>
          Foxhound also emails {also.join(" and ")}.{" "}
          <Link to="/settings/email">Change this in Settings</Link>
        </p>
      ) : null}
      {(saved.audit?.disputes?.open.count ?? 0) > 0 ? (
        <p>
          This button does not answer disputes.{" "}
          <Link to="/disputes/dashboard">See your disputes</Link>
        </p>
      ) : null}
    </div>
  );
}

export function AlertsField({ saved, error }: { saved: SetupData; error: string | undefined }) {
  return (
    <div className="fh-mt-5">
      <TextField
        announce
        name="notificationEmail"
        type="email"
        label="Your alerts"
        help="Foxhound tells you here about recovered payments and disputes."
        defaultValue={saved.notificationEmail}
        error={error}
      />
    </div>
  );
}
