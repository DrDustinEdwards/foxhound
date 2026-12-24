import { formatCount } from "@drdustinedwards/site-helpers/text";
import { ChartPanel } from "capsomer/react/chart-frame";
import { Disclosure } from "capsomer/react/disclosure";
import { Empty } from "capsomer/react/empty";
import { Link } from "capsomer/react/link";
import { TabLink, TabsNav, type RenderTabLink } from "capsomer/react/tabs";
import "capsomer/disclosure.css";
import "capsomer/empty.css";
import "capsomer/tabs.css";

import "~/components/charts.css";
import { DECLINE_CATEGORIES, type DeclineCategory } from "~/lib/constants";
import { accountScope } from "~/lib/auth/context";
import { sanitizeEmailPreviewHtml } from "~/lib/recovery/email-preview.server";
import { listExecutedRecoverySteps } from "~/lib/recovery/step-queries.server";
import {
  SEQUENCE_CATEGORY_DESCRIPTIONS,
  sequenceRateClassName,
} from "~/lib/recovery/sequence-categories";
import { drawStepPerformance, STEP_PERFORMANCE_NOTE } from "~/lib/recovery/sequence-chart";
import {
  buildCategorySections,
  summarizeStepPerformance,
  type StepCard,
  type StepPerformanceSummary,
} from "~/lib/recovery/sequence-performance";

import { ConsolePage } from "~/components/console-page";
import { StatPanel } from "~/components/stat-panel";
import type { Route } from "./+types/sequences";
import { noindexMeta } from "~/lib/seo/noindex";
import { markup } from "capsomer/behavior/trusted-html";
import { DeclineMark } from "~/components/decline-mark";

// /recovery/sequence: the sections are Capsomer's parts, the chart is Enarratio's, and the numbers and categories are Foxhound's engine (RECOVERY_SCHEDULES, six categories, silent retry first).

export const meta = noindexMeta("Sequences - Foxhound");

export async function loader({ context, request }: Route.LoaderArgs) {
  const { db, accountId } = accountScope(context);

  const rawSteps = await listExecutedRecoverySteps(db, accountId);
  // Sanitize once, here, server-side: the pure aggregation module never touches raw AI HTML (see email-preview.server.ts).
  const steps = rawSteps.map((s) => ({
    ...s,
    aiBodyHtml: s.aiBodyHtml ? sanitizeEmailPreviewHtml(s.aiBodyHtml) : null,
  }));

  const performance = summarizeStepPerformance(steps);
  // One decline type's steps at a time, chosen by ?type= (the tabs are links).
  const type = new URL(request.url).searchParams.get("type");
  const category = DECLINE_CATEGORIES.find((c) => c === type) ?? DECLINE_CATEGORIES[0];
  const [section] = buildCategorySections([category], steps);

  return { performance, section };
}

// The chart draws at the page's content width on the server, then at its
// measured width in the browser (ChartFrame).
const CHART_WIDTH = 1120;

function StatRow({ performance }: { performance: StepPerformanceSummary }) {
  return (
    <div className="fh-sequence-tiles">
      <StatPanel label="Emails sent" value={formatCount(performance.totalSent)} />
      <StatPanel
        label="Avg open rate"
        value={`${performance.avgOpenRatePct}%`}
        valueClassName={sequenceRateClassName(performance.avgOpenRatePct, "open")}
      />
      <StatPanel
        label="Avg click rate"
        value={`${performance.avgClickRatePct}%`}
        valueClassName={sequenceRateClassName(performance.avgClickRatePct, "click")}
      />
      <StatPanel
        label="Best step"
        value={performance.bestStep ? performance.bestStep.label : "-"}
        sub={
          performance.bestStep ? `${performance.bestStep.clickRatePct}% click rate` : "min 3 sends"
        }
      />
    </div>
  );
}

function StepPerformanceChart({ chart }: { chart: StepPerformanceSummary["chart"] }) {
  if (chart.length === 0) {
    return (
      <ChartPanel title="Step performance" empty={{ reason: "No step performance to show yet." }} />
    );
  }
  return (
    <ChartPanel
      title="Step performance"
      src={STEP_PERFORMANCE_NOTE}
      gridlines="none"
      width={CHART_WIDTH}
      draw={(width) => drawStepPerformance(chart, width)}
    />
  );
}

function Figure({ value, label, tone }: { value: string | number; label: string; tone?: string }) {
  return (
    <div className="fh-sequence-figure">
      <dd className={`fh-mono fh-body fh-semibold cap-num ${tone ?? "fh-text"}`}>{value}</dd>
      <dt className="fh-tiny fh-quiet">{label}</dt>
    </div>
  );
}

/** Three columns on every row, so the figures line up down the list: an email's sent, opened, and clicked; a retry's tried, then recovered in the last. */
function StepFigures({ card }: { card: StepCard }) {
  if (card.kind === "retry") {
    if (card.attempted === 0 || card.successRatePct === null) return <NoData />;
    return (
      <dl className="fh-sequence-figures">
        <Figure value={card.attempted} label="tried" />
        <Figure
          value={`${card.successRatePct}%`}
          label={`${card.recovered} recovered`}
          tone={sequenceRateClassName(card.successRatePct, "click")}
        />
      </dl>
    );
  }
  if (card.sent === 0 || card.openRatePct === null || card.clickRatePct === null) return <NoData />;
  return (
    <dl className="fh-sequence-figures">
      <Figure value={card.sent} label="sent" />
      <Figure
        value={`${card.openRatePct}%`}
        label="opened"
        tone={sequenceRateClassName(card.openRatePct, "open")}
      />
      <Figure
        value={`${card.clickRatePct}%`}
        label="clicked"
        tone={sequenceRateClassName(card.clickRatePct, "click")}
      />
    </dl>
  );
}

const NoData = () => <p className="fh-sequence-figures fh-tiny fh-quiet">No data yet</p>;

function StepRow({ card }: { card: StepCard }) {
  const sent = card.kind === "email" && card.sent > 0;
  return (
    <li className="fh-sequence-step">
      <div>
        <h3 className="fh-body fh-semibold fh-text">{card.label}</h3>
        {card.timingLabel ? <p className="fh-tiny fh-quiet">{card.timingLabel}</p> : null}
      </div>
      <div className="fh-sequence-what fh-small fh-quiet">
        {card.kind === "retry" ? (
          <p>Automatic retry. No email sent.</p>
        ) : sent && card.latestSubject ? (
          <p>Latest subject: {card.latestSubject}</p>
        ) : null}
        {sent && card.latestBodyHtml ? (
          <Disclosure variant="inline" summary="Preview latest email">
            {/* latestBodyHtml is sanitized server-side in the loader before it
                ever reaches this component (email-preview.server.ts). */}
            <div
              className="fh-sequence-body fh-relaxed"
              dangerouslySetInnerHTML={markup(card.latestBodyHtml)}
            />
          </Disclosure>
        ) : null}
      </div>
      <StepFigures card={card} />
    </li>
  );
}

// With script a tab swaps the steps in place; without it the link lands on #steps.
const tabLink: RenderTabLink = ({ href, ...props }) => (
  <Link to={href} preventScrollReset {...props} />
);

/** One decline type at a time: the tabs are links (?type=), so the page works without script, and each wears its type's mark. */
function CategoryTabs({ current }: { current: DeclineCategory }) {
  return (
    <TabsNav aria-label="Decline type" variant="line" renderLink={tabLink}>
      {DECLINE_CATEGORIES.map((category) => (
        <TabLink
          key={category}
          href={`/recovery/sequence?type=${category}#steps`}
          current={category === current}
        >
          <DeclineMark category={category} />
        </TabLink>
      ))}
    </TabsNav>
  );
}

export default function RecoverySequences({ loaderData }: Route.ComponentProps) {
  const { performance, section } = loaderData;

  return (
    <ConsolePage title="Sequences">
      {performance.totalSent === 0 ? (
        <Empty kind="nothing-yet" title="No emails sent yet" />
      ) : (
        <StatRow performance={performance} />
      )}

      <div className="fh-mt-6">
        <StepPerformanceChart chart={performance.chart} />
      </div>

      <section
        id="steps"
        className="fh-sequence-steps fh-mt-7-5"
        aria-label="Steps by decline type"
      >
        <CategoryTabs current={section.category} />
        <p className="fh-sequence-lead fh-small fh-quiet">
          {SEQUENCE_CATEGORY_DESCRIPTIONS[section.category]}
        </p>
        <ol className="fh-sequence-list">
          {section.stepCards.map((card) => (
            <StepRow key={card.stepType} card={card} />
          ))}
        </ol>
      </section>
    </ConsolePage>
  );
}
